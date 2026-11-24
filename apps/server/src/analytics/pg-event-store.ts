import { Injectable } from '@nestjs/common';
import { config } from '../config.js';
import { limiter } from '../core/limit.js';
import { PrismaService } from '../core/prisma.service.js';
import { EventStore } from './event-store.js';
import * as acq from './sql/acquisition.js';
import * as cohort from './sql/cohort.js';
import type { Run, Scope } from './sql/common.js';
import * as corr from './sql/correlation.js';
import * as ev from './sql/events.js';
import * as fun from './sql/funnel.js';
import * as life from './sql/lifecycle.js';
import * as paths from './sql/paths.js';
import * as ret from './sql/retention.js';
import * as trends from './sql/trends.js';
import * as web from './sql/web.js';

/** Live polls running at once per replica (each holds one pool connection for a few milliseconds). */
export const LIVE_CONCURRENCY = 3;

/** PostgreSQL implementation: raw parameterized SQL on the partitioned events table, under the tenant's RLS context. */
@Injectable()
export class PgEventStore extends EventStore {
  /** Forks (trend series, shards) each hold a connection: bounded, so analytics can never take the whole pool. */
  private readonly slot = limiter(config.analyticsConcurrency);
  /**
   * Live feeds poll every 2 s per open tab: sharing `slot` with the analyses would let a few dozen tabs queue every dashboard
   * query behind them. Their own small semaphore keeps both sides from starving each other (a live poll is one indexed lookup).
   */
  private readonly liveSlot = limiter(LIVE_CONCURRENCY);
  constructor(private readonly prisma: PrismaService) { super(); }

  /** One transaction per query: RLS context + a statement timeout so a heavy query cannot pile up. */
  private run<T>(s: Scope, fn: (run: Run) => Promise<T>, slot = this.slot): Promise<T> {
    return slot(() => this.prisma.withOrg(s.orgId, async (tx) => {
      // JIT costs more than it saves on these short scans; a larger work_mem keeps hash aggregates in memory.
      // Month-sized scans parallelize well: allow up to 4 workers (needs max_parallel_workers >= 4, see docs).
      await tx.$executeRaw`SELECT set_config('statement_timeout', '30000', true), set_config('jit', 'off', true), set_config('work_mem', '64MB', true),
        set_config('max_parallel_workers_per_gather', '4', true), set_config('parallel_setup_cost', '10', true), set_config('parallel_tuple_cost', '0.005', true),
        set_config('min_parallel_table_scan_size', '1MB', true), set_config('min_parallel_index_scan_size', '256kB', true)`;
      return fn((q) => tx.$queryRaw(q));
    }, { timeout: 35_000 }));
  }

  list: EventStore['list'] = (s, q) => this.run(s, (r) => ev.listEvents(r, s, q));
  names: EventStore['names'] = (s, f, search, limit) => this.run(s, (r) => ev.eventNames(r, s, f, search, limit));
  propertyKeys: EventStore['propertyKeys'] = (s, f, name) => this.run(s, (r) => ev.propertyKeys(r, s, f, name));
  propertyValues: EventStore['propertyValues'] = (s, f, key, name, limit) => this.run(s, (r) => ev.propertyValues(r, s, f, key, name, limit));
  live: EventStore['live'] = (s, after, limit, env) => this.run(s, (r) => ev.liveEvents(r, s, after, limit, env), this.liveSlot);
  trends: EventStore['trends'] = (s, q) => trends.trends((fn) => this.run(s, fn), s, q);
  funnel: EventStore['funnel'] = (s, q) => fun.funnel((fn) => this.run(s, fn), s, q);
  funnelDropped: EventStore['funnelDropped'] = (s, q, step, limit, offset) => this.run(s, (r) => fun.funnelDropped(r, s, q, step, limit, offset));
  retention: EventStore['retention'] = (s, q) => this.run(s, (r) => ret.retention(r, s, q));
  paths: EventStore['paths'] = (s, q) => paths.paths((fn) => this.run(s, fn), s, q);
  lifecycle: EventStore['lifecycle'] = (s, q) => this.run(s, (r) => life.lifecycle(r, s, q));
  stickiness: EventStore['stickiness'] = (s, q) => this.run(s, (r) => life.stickiness(r, s, q));
  correlation: EventStore['correlation'] = (s, q) => this.run(s, (r) => corr.correlation(r, s, q));
  attribution: EventStore['attribution'] = (s, q) => this.run(s, (r) => acq.attribution(r, s, q));
  web: EventStore['web'] = (s, q) => web.web((fn) => this.run(s, fn), s, q);
  cohortUids: EventStore['cohortUids'] = (s, d, limit) => this.run(s, (r) => cohort.cohortUids(r, s, d, limit));
  exposureOutcomes: EventStore['exposureOutcomes'] = (s, q) => this.run(s, (r) => cohort.exposureOutcomes(r, s, q));
  frustration: EventStore['frustration'] = (s, f, limit) => this.run(s, (r) => ev.frustration(r, s, f, limit));
  heatmapDay: EventStore['heatmapDay'] = (s, day) => this.run(s, (r) => ev.heatmapDay(r, s, day));
  pageSessions: EventStore['pageSessions'] = (s, re, limit, device) => this.run(s, (r) => ev.pageSessions(r, s, re, limit, device));
}
