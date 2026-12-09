import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Gauge } from 'prom-client';
import { MetricsService } from '../core/metrics.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { UsageService, usagePeriod } from '../core/usage.service.js';
import { DAY_MS, ROLLED_METRICS, computeDays, dayKey, firstOpenDay, monthStart, utcDay } from '../core/usage-daily.js';
import { runLocked } from '../core/lock.js';

export const DRIFT_THRESHOLD = 0.01;

/** Relative gap between the counter and what is actually stored (0 when both are 0). */
export const driftRatio = (counted: number, actual: number) => (counted === 0 && actual === 0 ? 0 : Math.abs(counted - actual) / Math.max(actual, counted, 1));

type Drift = { org: string; metric: string; counted: number; actual: number; ratio: number };

/**
 * NFR-20: daily comparison of org_usage with the stored data, current period. Metrics carry no organization label.
 *
 * Incremental: closed UTC days are rolled up once into org_usage_daily (org_metering_state remembers the last one), so a run only reads the
 * data received since the previous run. The month total compared with the counters is the rolled days plus today, read live. Each
 * organization is processed on its own: a failure is logged, leaves its watermark where it was (the next run redoes those days) and does
 * not stop the others.
 */
@Injectable()
export class MeteringService {
  private readonly log = new Logger('Metering');
  private readonly maxDrift: Gauge;
  private readonly driftOrgs: Gauge;
  private readonly failedOrgs: Gauge;

  constructor(private readonly prisma: PrismaService, private readonly usage: UsageService, metrics: MetricsService) {
    this.maxDrift = new Gauge({ name: 'sheeptrack_usage_drift_ratio_max', help: 'Largest relative gap between org_usage and stored data (last reconciliation)', registers: [metrics.registry] });
    this.driftOrgs = new Gauge({ name: 'sheeptrack_usage_drift_organizations', help: 'Organizations whose usage counters drift more than 1% from stored data', registers: [metrics.registry] });
    this.failedOrgs = new Gauge({ name: 'sheeptrack_metering_failed_organizations', help: 'Organizations the last metering run could not process', registers: [metrics.registry] });
  }

  @Cron('45 3 * * *')
  tick() {
    return runLocked(this.log, 'metering', async () => { await this.run(); });
  }

  async run(now = new Date()): Promise<Drift[]> {
    await this.usage.flush(); // pending in-memory increments would look like drift
    const period = usagePeriod(now);
    const today = utcDay(now);
    const orgs = await this.prisma.organization.findMany({ select: { id: true } });
    const drifts: Drift[] = [];
    let max = 0;
    let failed = 0;
    for (const { id } of orgs) {
      try {
        const actual = await this.rollUp(id, now, today);
        const rows = await this.prisma.withOrg(id, (tx) => tx.orgUsage.findMany({ where: { organizationId: id, period } }));
        for (const [metric, value] of Object.entries(actual)) {
          const counted = Number(rows.find((r) => r.metric === metric)?.value ?? 0);
          const ratio = driftRatio(counted, value);
          max = Math.max(max, ratio);
          if (ratio > DRIFT_THRESHOLD) {
            drifts.push({ org: id, metric, counted, actual: value, ratio });
            this.log.warn(`usage drift ${(ratio * 100).toFixed(1)}% org=${id} metric=${metric} counted=${counted} stored=${value}`);
          }
        }
      } catch (err) {
        failed++;
        this.log.error(`metering failed org=${id}: ${(err as Error).message}`);
      }
    }
    this.maxDrift.set(max);
    this.driftOrgs.set(new Set(drifts.map((d) => d.org)).size);
    this.failedOrgs.set(failed);
    return drifts;
  }

  /** Rolls the closed days since the watermark into org_usage_daily (one transaction with the watermark), returns the month totals. */
  private async rollUp(orgId: string, now: Date, today: Date) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const open = await firstOpenDay(tx, orgId, now);
      if (open.getTime() < today.getTime()) {
        const days = await computeDays(tx, orgId, open, today);
        for (const [d, counts] of days) {
          for (const metric of ROLLED_METRICS) {
            const value = counts[metric];
            if (value === 0) continue;
            const day = new Date(`${d}T00:00:00Z`);
            await tx.orgUsageDaily.upsert({
              where: { organizationId_day_metric: { organizationId: orgId, day, metric } },
              create: { organizationId: orgId, day, metric, value }, update: { value },
            });
          }
        }
        const rolledThrough = new Date(today.getTime() - DAY_MS);
        await tx.orgMeteringState.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, rolledThrough }, update: { rolledThrough } });
      }
      const first = monthStart(now);
      const rolled = await tx.orgUsageDaily.groupBy({
        by: ['metric'], _sum: { value: true },
        where: { organizationId: orgId, day: { gte: first, lt: today }, metric: { in: ['events', 'replay_sessions', 'replay_bytes'] } },
      });
      const live = await computeDays(tx, orgId, today, new Date(today.getTime() + DAY_MS));
      const todayCounts = live.get(dayKey(today));
      const total = (m: 'events' | 'replay_sessions' | 'replay_bytes') => Number(rolled.find((r) => r.metric === m)?._sum.value ?? 0) + (todayCounts?.[m] ?? 0);
      return { events: total('events'), replay_sessions: total('replay_sessions'), replay_bytes: total('replay_bytes') };
    });
  }
}
