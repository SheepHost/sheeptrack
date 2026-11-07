import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { config } from '../config.js';
import { PrismaService } from './prisma.service.js';

export type UsageMetric = 'events' | 'replay_sessions' | 'replay_bytes' | 'flag_evaluations';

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
 */
@Injectable()
export class UsageService implements OnModuleDestroy {
  private readonly log = new Logger('UsageService');
  private pending = new Map<string, number>();
  private stored = new Map<string, number>();

  add(orgId: string, metric: UsageMetric, n: number) {
    if (n <= 0) return;
    const k = `${orgId}|${usagePeriod()}|${metric}`;
    this.pending.set(k, (this.pending.get(k) ?? 0) + n);
  }

  async current(orgId: string, metric: UsageMetric): Promise<number> {
    const period = usagePeriod();
    const k = `${orgId}|${period}|${metric}`;
    if (!this.stored.has(k)) {
      const row = await this.prisma.withOrg(orgId, (tx) =>
        tx.orgUsage.findUnique({ where: { organizationId_period_metric: { organizationId: orgId, period, metric } } }));
      this.stored.set(k, Number(row?.value ?? 0));
    }
    return this.stored.get(k)! + (this.pending.get(k) ?? 0);
  }

  /** True when the monthly quota bound to `metric` is reached. */
  async overQuota(orgId: string, metric: UsageMetric, limits: OrgLimits): Promise<boolean> {
    const key = LIMIT_OF[metric];
    const max = key ? limits[key] : undefined;
    return max !== undefined && max !== null && (await this.current(orgId, metric)) >= max;
  }

  constructor(private readonly prisma: PrismaService) {}

  @Interval(10_000)
  async flush() {
    const batch = this.pending;
    this.pending = new Map();
    for (const [k, n] of batch) {
      const [organizationId, period, metric] = k.split('|');
      try {
        const row = await this.prisma.withOrg(organizationId, (tx) => tx.orgUsage.upsert({
          where: { organizationId_period_metric: { organizationId, period, metric } },
          create: { organizationId, period, metric, value: n },
          update: { value: { increment: n } },
        }));
        this.stored.set(k, Number(row.value));
      } catch (err) {
        this.pending.set(k, (this.pending.get(k) ?? 0) + n); // retry next tick, never drop counts
        this.log.warn(`usage flush failed: ${(err as Error).message}`);
      }
    }
  }

  async onModuleDestroy() {
    await this.flush();
  }
}
