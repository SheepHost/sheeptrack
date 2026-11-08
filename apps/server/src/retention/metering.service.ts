import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Gauge } from 'prom-client';
import { MetricsService } from '../core/metrics.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { UsageService, usagePeriod } from '../core/usage.service.js';
import { runLocked } from '../core/lock.js';

export const DRIFT_THRESHOLD = 0.01;

/** Relative gap between the counter and what is actually stored (0 when both are 0). */
export const driftRatio = (counted: number, actual: number) => (counted === 0 && actual === 0 ? 0 : Math.abs(counted - actual) / Math.max(actual, counted, 1));

/** NFR-20: daily comparison of org_usage with the stored data, current period. Metrics carry no organization label. */
@Injectable()
export class MeteringService {
  private readonly log = new Logger('Metering');
  private readonly maxDrift: Gauge;
  private readonly driftOrgs: Gauge;

  constructor(private readonly prisma: PrismaService, private readonly usage: UsageService, metrics: MetricsService) {
    this.maxDrift = new Gauge({ name: 'sheeptrack_usage_drift_ratio_max', help: 'Largest relative gap between org_usage and stored data (last reconciliation)', registers: [metrics.registry] });
    this.driftOrgs = new Gauge({ name: 'sheeptrack_usage_drift_organizations', help: 'Organizations whose usage counters drift more than 1% from stored data', registers: [metrics.registry] });
  }

  @Cron('45 3 * * *')
  tick() {
    return runLocked(this.log, 'metering', async () => void (await this.run()));
  }

  async run(now = new Date()): Promise<{ org: string; metric: string; counted: number; actual: number; ratio: number }[]> {
    await this.usage.flush(); // pending in-memory increments would look like drift
    const period = usagePeriod(now);
    const from = new Date(`${period}-01T00:00:00Z`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const orgs = await this.prisma.organization.findMany({ select: { id: true } });
    const drifts: { org: string; metric: string; counted: number; actual: number; ratio: number }[] = [];
    let max = 0;
    for (const { id } of orgs) {
      const actual = await this.prisma.withOrg(id, async (tx) => ({
        events: Number((await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM events WHERE organization_id = ${id}::uuid AND received_at >= ${from} AND received_at < ${to}`)[0].n),
        replay_sessions: Number((await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM (
          SELECT min(created_at) AS m FROM replay_chunks WHERE organization_id = ${id}::uuid GROUP BY project_id, session_id) s WHERE m >= ${from} AND m < ${to}`)[0].n),
        replay_bytes: Number((await tx.$queryRaw<{ n: bigint | null }[]>`SELECT sum(bytes) AS n FROM replay_chunks WHERE organization_id = ${id}::uuid AND created_at >= ${from} AND created_at < ${to}`)[0].n ?? 0),
      }));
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
    }
    this.maxDrift.set(max);
    this.driftOrgs.set(new Set(drifts.map((d) => d.org)).size);
    return drifts;
  }
}
