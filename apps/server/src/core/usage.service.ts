import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { config } from '../config.js';
import { PrismaService } from './prisma.service.js';

/** `credit_*`: the part of events, replay sessions and replay bytes accepted beyond the quota on credits (billing/credits.ts). */
export type UsageMetric = 'events' | 'replay_sessions' | 'replay_bytes' | 'flag_evaluations' | 'credit_events' | 'credit_replay_sessions' | 'credit_replay_bytes';

/** plans.limits; absent = unlimited (FR-ORG-06). */
export interface OrgLimits {
  ingest_rps?: number;
  events_per_month?: number;
  replay_sessions_per_month?: number;
  replay_bytes_per_month?: number;
  projects?: number;
}

/** Global defaults applied when the organization has no plan or the plan leaves a limit out. */
export const DEFAULT_LIMITS: OrgLimits = { ingest_rps: 1000 };

export const limitsOf = (plan?: { limits: unknown } | null): OrgLimits => ({ ...DEFAULT_LIMITS, ...((plan?.limits as OrgLimits | null) ?? {}) });

/** Id of the DEFAULT_PLAN plan (free tier), or null when unset or missing. */
export async function defaultPlanId(db: Pick<PrismaService, 'plan'>): Promise<string | null> {
  if (!config.defaultPlan) return null;
  const plan = await db.plan.findUnique({ where: { name: config.defaultPlan }, select: { id: true } });
  if (!plan) new Logger('Plans').warn(`DEFAULT_PLAN "${config.defaultPlan}" does not exist: organization left without a plan`);
  return plan?.id ?? null;
}

export const usagePeriod = (d = new Date()) => d.toISOString().slice(0, 7);

const LIMIT_OF: Partial<Record<UsageMetric, keyof OrgLimits>> = {
  events: 'events_per_month',
  replay_sessions: 'replay_sessions_per_month',
  replay_bytes: 'replay_bytes_per_month',
};

/**
 * org_usage counters (FR-ORG-05): increments are aggregated in memory and flushed every 10 s.
 * shortcut: up to 10 s of counts are lost on a crash, and limits are per process; fine for the 1-container target.
 *
 * A counter is the sum of three parts: `stored` (last value read from or written to the database), `inflight` (a flush batch
 * being upserted, not yet in `stored`) and `pending` (not flushed yet). Reads and flushes of one key are serialized so a read
 * that started before a flush cannot overwrite the value that flush just stored. Only the current period is kept in memory.
 */
@Injectable()
export class UsageService implements OnModuleDestroy {
  private readonly log = new Logger('UsageService');
  private pending = new Map<string, number>();
  private readonly inflight = new Map<string, number>();
  private readonly stored = new Map<string, number>();
  /** flag_evaluations per organization and UTC day (`org|YYYY-MM-DD`), flushed into org_usage_daily. */
  private pendingDays = new Map<string, number>();
  private readonly locks = new Map<string, Promise<unknown>>();

  /** Overridable clock (tests). */
  protected now = () => new Date();

  add(orgId: string, metric: UsageMetric, n: number) {
    if (n <= 0) return;
    const k = `${orgId}|${usagePeriod(this.now())}|${metric}`;
    this.pending.set(k, (this.pending.get(k) ?? 0) + n);
    if (metric === 'flag_evaluations') {
      const dk = `${orgId}|${this.now().toISOString().slice(0, 10)}`;
      this.pendingDays.set(dk, (this.pendingDays.get(dk) ?? 0) + n);
    }
  }

  async current(orgId: string, metric: UsageMetric): Promise<number> {
    const period = usagePeriod(this.now());
    const k = `${orgId}|${period}|${metric}`;
    if (!this.stored.has(k)) {
      await this.locked(k, async () => {
        if (this.stored.has(k)) return; // a flush stored a fresher value while this read waited
        const row = await this.prisma.withOrg(orgId, (tx) =>
          tx.orgUsage.findUnique({ where: { organizationId_period_metric: { organizationId: orgId, period, metric } } }));
        this.stored.set(k, Number(row?.value ?? 0));
      });
    }
    return (this.stored.get(k) ?? 0) + (this.inflight.get(k) ?? 0) + (this.pending.get(k) ?? 0);
  }

  /** Records a value another writer just committed to org_usage (the replay session counter is bumped in the ingestion transaction): never lowers the cache. */
  observe(orgId: string, metric: UsageMetric, value: number) {
    const k = `${orgId}|${usagePeriod(this.now())}|${metric}`;
    if (value > (this.stored.get(k) ?? -1)) this.stored.set(k, value);
  }

  /** True when the monthly quota bound to `metric` is reached. */
  async overQuota(orgId: string, metric: UsageMetric, limits: OrgLimits): Promise<boolean> {
    const key = LIMIT_OF[metric];
    const max = key ? limits[key] : undefined;
    return max !== undefined && max !== null && (await this.current(orgId, metric)) >= max;
  }

  constructor(private readonly prisma: PrismaService) {}

  /** Runs `fn` after every earlier call for the same key has settled (success or not). */
  private locked<T>(k: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(k) ?? Promise.resolve()).then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(k, tail);
    void tail.then(() => { if (this.locks.get(k) === tail) this.locks.delete(k); });
    return run;
  }

  @Interval(10_000)
  async flush() {
    const period = usagePeriod(this.now());
    // Past periods are never read again (the quota is monthly): without this the map would grow with every month.
    for (const k of this.stored.keys()) if (k.split('|')[1] !== period) this.stored.delete(k);
    const batch = this.pending;
    this.pending = new Map();
    for (const [k, n] of batch) this.inflight.set(k, (this.inflight.get(k) ?? 0) + n);
    for (const [k, n] of batch) {
      const [organizationId, keyPeriod, metric] = k.split('|');
      try {
        await this.locked(k, async () => {
          const row = await this.prisma.withOrg(organizationId, (tx) => tx.orgUsage.upsert({
            where: { organizationId_period_metric: { organizationId, period: keyPeriod, metric } },
            create: { organizationId, period: keyPeriod, metric, value: n },
            update: { value: { increment: n } },
          }));
          if (keyPeriod === usagePeriod(this.now())) this.stored.set(k, Number(row.value));
          this.settle(k, n); // in the same synchronous step as stored.set: current() never sees the batch in both `stored` and `inflight`
        });
      } catch (err) {
        this.settle(k, n);
        this.pending.set(k, (this.pending.get(k) ?? 0) + n); // retry next tick, never drop counts
        this.log.warn(`usage flush failed: ${(err as Error).message}`);
      }
    }
    await this.flushDays();
  }

  /** Per-day flag_evaluations. Reads of the daily series come from the database, so they lag by at most one flush interval. */
  private async flushDays() {
    const batch = this.pendingDays;
    this.pendingDays = new Map();
    for (const [k, n] of batch) {
      const [organizationId, day] = k.split('|');
      try {
        await this.prisma.withOrg(organizationId, (tx) => tx.orgUsageDaily.upsert({
          where: { organizationId_day_metric: { organizationId, day: new Date(`${day}T00:00:00Z`), metric: 'flag_evaluations' } },
          create: { organizationId, day: new Date(`${day}T00:00:00Z`), metric: 'flag_evaluations', value: n },
          update: { value: { increment: n } },
        }));
      } catch (err) {
        this.pendingDays.set(k, (this.pendingDays.get(k) ?? 0) + n); // retry next tick, never drop counts
        this.log.warn(`daily usage flush failed: ${(err as Error).message}`);
      }
    }
  }

  private settle(k: string, n: number) {
    const left = (this.inflight.get(k) ?? 0) - n;
    if (left > 0) this.inflight.set(k, left); else this.inflight.delete(k);
  }

  async onModuleDestroy() {
    await this.flush();
  }
}
