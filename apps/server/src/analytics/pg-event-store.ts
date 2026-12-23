import { HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config.js';
import { AbortedWhileWaiting, BusyError, fairLimiter, limiter } from '../core/limit.js';
import { httpFromDbError, isStatementTimeout, isTransactionTimeout } from '../core/db-errors.js';
import { PrismaService } from '../core/prisma.service.js';
import { RequestSignal } from '../core/request-signal.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { EventStore } from './event-store.js';
import * as acq from './sql/acquisition.js';
import * as cohort from './sql/cohort.js';
import type { Run, Scope } from './sql/common.js';
import * as corr from './sql/correlation.js';
import * as ev from './sql/events.js';
import * as fun from './sql/funnel.js';
import { funnelDropErrors } from './sql/funnel-errors.js';
import * as life from './sql/lifecycle.js';
import * as paths from './sql/paths.js';
import * as ret from './sql/retention.js';
import * as rev from './sql/revenue.js';
import * as trends from './sql/trends.js';
import * as web from './sql/web.js';

/** Live polls running at once per replica (each holds one pool connection for a few milliseconds). */
export const LIVE_CONCURRENCY = 3;

/** The client closed the connection: nobody reads the answer any more (499 is the usual status for that, not logged as a server error). */
class ClientGone extends HttpException { constructor() { super('Client closed request', 499); } }

/** Queue refusals become answers the dashboard can show (and retry): 429 when one organization has too many queries waiting, 503 otherwise. */
function translate(e: unknown): unknown {
  if (e instanceof AbortedWhileWaiting) return new ClientGone();
  // A statement cancelled because the client left (pg_cancel_backend) looks like a timeout: nobody reads that answer.
  if (RequestSignal.get()?.aborted && (isStatementTimeout(e) || isTransactionTimeout(e))) return new ClientGone();
  const db = httpFromDbError(e);
  if (db) return db;
  if (e instanceof BusyError) {
    const retryAfter = Math.max(1, Math.ceil(config.analyticsQueueWaitMs / 2000));
    if (e.reason === 'key_queue_full') return new TooManyRequestsException(retryAfter, 'Too many analyses are already waiting for this organization. Try again in a few seconds.');
    return new ServiceUnavailableException({ statusCode: 503, message: e.reason === 'wait_timeout' ? 'The analytics engine is busy: your query waited too long for a free slot. Try again in a few seconds.' : 'The analytics engine is overloaded. Try again in a few seconds.', retryAfter });
  }
  return e;
}

/** PostgreSQL implementation: raw parameterized SQL on the partitioned events table, under the tenant's RLS context. */
@Injectable()
export class PgEventStore extends EventStore {
  /**
   * Forks (trend series, web analytics queries) each hold a connection: bounded, so analytics can never take the whole pool. The slots are shared
   * fairly between organizations (round robin), the queue is bounded and a query waits a limited time.
   */
  private readonly slot = fairLimiter(config.analyticsConcurrency, { maxQueue: config.analyticsQueueMax, maxQueuePerKey: config.analyticsQueuePerOrg, waitMs: config.analyticsQueueWaitMs });
  /**
   * Live feeds poll every 2 s per open tab: sharing `slot` with the analyses would let a few dozen tabs queue every dashboard
   * query behind them. Their own small semaphore keeps both sides from starving each other (a live poll is one indexed lookup).
   */
  private readonly liveSlot = limiter(LIVE_CONCURRENCY);
  constructor(private readonly prisma: PrismaService) { super(); }

  /** One transaction per query: RLS context + a statement timeout so a heavy query cannot pile up. */
  private run<T>(s: Scope, fn: (run: Run) => Promise<T>): Promise<T> {
    return this.queued(s, fn, (job) => this.slot(s.orgId, job, RequestSignal.get()));
  }

  /** Same transaction on the live feed's own semaphore (no fairness or timeout: a poll is one indexed lookup). */
  private runLive<T>(s: Scope, fn: (run: Run) => Promise<T>): Promise<T> {
    return this.queued(s, fn, (job) => this.liveSlot(job));
  }

  private queued<T>(s: Scope, fn: (run: Run) => Promise<T>, schedule: (job: () => Promise<T>) => Promise<T>): Promise<T> {
    const signal = RequestSignal.get();
    return schedule(() => this.prisma.withOrg(s.orgId, async (tx) => {
      // JIT costs more than it saves on these short scans; a larger work_mem keeps hash aggregates in memory.
      // Month-sized scans parallelize well: allow up to 4 workers (needs max_parallel_workers >= 4, see docs).
      await tx.$executeRaw`SELECT set_config('statement_timeout', '30000', true), set_config('jit', 'off', true), set_config('work_mem', '64MB', true),
        set_config('max_parallel_workers_per_gather', '4', true), set_config('parallel_setup_cost', '10', true), set_config('parallel_tuple_cost', '0.005', true),
        set_config('min_parallel_table_scan_size', '1MB', true), set_config('min_parallel_index_scan_size', '256kB', true)`;
      const stop = signal ? await this.cancelWhenAborted(tx, signal) : undefined;
      try {
        return await fn((q) => {
          if (signal?.aborted) throw new ClientGone();
          return tx.$queryRaw(q);
        });
      } finally {
        await stop?.();
      }
    }, { timeout: 35_000 })).catch((e) => { throw translate(e); });
  }

  /**
   * When `signal` fires, cancels the statement this transaction is running (pg_cancel_backend) instead of letting it run on for a client
   * that is gone. The backend is matched on its transaction start too, so a connection already reused by another transaction is never hit.
   * Returns the function that stops listening, to await when the transaction body is over: a cancel already on its way must land before the
   * COMMIT or ROLLBACK is sent. Otherwise it can cancel that statement, and the connection goes back to the pool inside an aborted
   * transaction: the next request that gets it fails with 25P02. Once pg_cancel_backend has answered, PostgreSQL ignores the signal
   * if the backend is idle.
   */
  private async cancelWhenAborted(tx: Parameters<Parameters<PrismaService['withOrg']>[1]>[0], signal: AbortSignal): Promise<() => Promise<void>> {
    if (signal.aborted) throw new ClientGone();
    const [me] = await tx.$queryRaw<{ pid: number; started: string }[]>`SELECT pg_backend_pid() AS pid, now()::text AS started`;
    if (!me) return async () => {};
    let sent: Promise<unknown> | undefined;
    const cancel = () => {
      sent = this.prisma.$queryRaw`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pid = ${me.pid}::int AND xact_start = ${me.started}::timestamptz`.catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    return async () => { signal.removeEventListener('abort', cancel); await sent; };
  }

  list: EventStore['list'] = (s, q) => this.run(s, (r) => ev.listEvents(r, s, q));
  names: EventStore['names'] = (s, f, search, limit) => this.run(s, (r) => ev.eventNames(r, s, f, search, limit));
  propertyKeys: EventStore['propertyKeys'] = (s, f, name) => this.run(s, (r) => ev.propertyKeys(r, s, f, name));
  propertyValues: EventStore['propertyValues'] = (s, f, key, name, limit) => this.run(s, (r) => ev.propertyValues(r, s, f, key, name, limit));
  live: EventStore['live'] = (s, after, limit, env) => this.runLive(s, (r) => ev.liveEvents(r, s, after, limit, env));
  trends: EventStore['trends'] = (s, q) => trends.trends((fn) => this.run(s, fn), s, q);
  funnel: EventStore['funnel'] = (s, q) => fun.funnel((fn) => this.run(s, fn), s, q);
  funnelDropped: EventStore['funnelDropped'] = (s, q, step, limit, offset) => this.run(s, (r) => fun.funnelDropped(r, s, q, step, limit, offset));
  funnelDropErrors: EventStore['funnelDropErrors'] = (s, q, step, requests) => this.run(s, (r) => funnelDropErrors(r, s, q, step, requests));
  retention: EventStore['retention'] = (s, q) => this.run(s, (r) => ret.retention(r, s, q));
  paths: EventStore['paths'] = (s, q) => paths.paths((fn) => this.run(s, fn), s, q);
  lifecycle: EventStore['lifecycle'] = (s, q) => this.run(s, (r) => life.lifecycle(r, s, q));
  stickiness: EventStore['stickiness'] = (s, q) => this.run(s, (r) => life.stickiness(r, s, q));
  correlation: EventStore['correlation'] = (s, q) => this.run(s, (r) => corr.correlation(r, s, q));
  attribution: EventStore['attribution'] = (s, q) => this.run(s, (r) => acq.attribution(r, s, q));
  web: EventStore['web'] = (s, q) => web.web((fn) => this.run(s, fn), s, q);
  revenue: EventStore['revenue'] = (s, f, r) => this.run(s, (q) => rev.revenueBySource(q, s, f, r));
  revenuePreview: EventStore['revenuePreview'] = (s, f, r) => this.run(s, (q) => rev.revenuePreview(q, s, f, r));
  revenueSuggestions: EventStore['revenueSuggestions'] = (s, f, event) => this.run(s, (q) => rev.revenueSuggestions(q, s, f, event));
  cohortUids: EventStore['cohortUids'] = (s, d, limit) => this.run(s, (r) => cohort.cohortUids(r, s, d, limit));
  exposureOutcomes: EventStore['exposureOutcomes'] = (s, q) => this.run(s, (r) => cohort.exposureOutcomes(r, s, q));
  goalReach: EventStore['goalReach'] = (s, q) => this.run(s, (r) => cohort.goalReach(r, s, q));
  exposureRevenue: EventStore['exposureRevenue'] = (s, q, r) => this.run(s, (run) => cohort.exposureRevenue(run, s, q, r));
  frustration: EventStore['frustration'] = (s, f, limit) => this.run(s, (r) => ev.frustration(r, s, f, limit));
  heatmapDay: EventStore['heatmapDay'] = (s, day) => this.run(s, (r) => ev.heatmapDay(r, s, day));
  pageSessions: EventStore['pageSessions'] = (s, re, limit, device) => this.run(s, (r) => ev.pageSessions(r, s, re, limit, device));
}
