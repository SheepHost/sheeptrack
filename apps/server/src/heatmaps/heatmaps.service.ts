import { GetObjectCommand } from '@aws-sdk/client-s3';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { gunzipSync } from 'node:zlib';
import { AnalyticsService, resolveFilters } from '../analytics/analytics.service.js';
import { withAdvisoryLock } from '../analytics/lock.js';
import { globToRegex, sql } from '../analytics/sql/common.js';
import { HEATMAP_GRID } from '../analytics/sql/events.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';

const localDay = (tz: string, daysAgo: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(new Date(Date.now() - daysAgo * 86400_000));
/** Inclusive day range, same rules as resolveFilters (default last 30 days, at most 400) except that from = to is one day. */
export function dayRange(from?: string, to?: string, now = new Date()) {
  const t = to ? new Date(to) : now;
  const f = from ? new Date(from) : new Date(t.getTime() - 30 * 86400_000);
  if (!(f <= t)) throw new BadRequestException('dateFrom must be before dateTo');
  if (t.getTime() - f.getTime() > 400 * 86400_000) throw new BadRequestException('Period is limited to 400 days');
  return { from: f.toISOString().slice(0, 10), to: t.toISOString().slice(0, 10) };
}

@Injectable()
export class HeatmapsService {
  private readonly log = new Logger('HeatmapsService');
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly s3: S3Service) {}

  /** (Re)builds one local day of aggregates; idempotent. */
  async aggregateDay(orgId: string, projectId: string, day: string): Promise<number> {
    const scope = await this.analytics.scope(projectId, orgId);
    const rows = await this.analytics.store.heatmapDay(scope, day);
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.$executeRaw`DELETE FROM heatmap_aggregates WHERE project_id = ${projectId}::uuid AND day = ${day}::date`;
      if (!rows.length) return;
      await tx.$executeRaw`
        INSERT INTO heatmap_aggregates (project_id, organization_id, url_pattern, day, kind, x, y, count)
        SELECT ${projectId}::uuid, ${orgId}::uuid, r.u, ${day}::date, r.k, r.x, r.y, r.n
        FROM unnest(${rows.map((r) => r.urlPattern)}::text[], ${rows.map((r) => r.kind)}::text[], ${rows.map((r) => r.x)}::int[], ${rows.map((r) => r.y)}::int[], ${rows.map((r) => r.count)}::bigint[])
             AS r(u, k, x, y, n)`;
    });
    return rows.length;
  }

  /** Daily job: yesterday (project timezone) for every project; 2 days back too, to catch late events. */
  @Cron('0 30 2 * * *')
  async aggregateAll() {
    try {
      await withAdvisoryLock(this.prisma, 'heatmaps.aggregate', async () => {
        for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, timezone: true } })) {
          for (const back of [1, 2]) {
            try { await this.aggregateDay(p.organizationId, p.id, localDay(p.timezone, back)); } catch (e) { this.log.error(`project ${p.id}: ${(e as Error).message}`); }
          }
        }
      });
    } catch (e) {
      this.log.error(`aggregateAll failed: ${(e as Error).message}`);
    }
  }

  async clicks(orgId: string, projectId: string, pattern: string, q: { dateFrom?: string; dateTo?: string }) {
    const d = dayRange(q.dateFrom, q.dateTo);
    const points = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ x: number; y: number; n: number }[]>(sql`
      SELECT x, y, sum(count)::int AS n FROM heatmap_aggregates
      WHERE project_id = ${projectId}::uuid AND kind = 'click' AND day BETWEEN ${d.from}::date AND ${d.to}::date AND url_pattern ~ ${globToRegex(pattern)}::text
      GROUP BY x, y ORDER BY n DESC, x, y LIMIT 5000`));
    return { urlPattern: pattern, grid: HEATMAP_GRID, total: points.reduce((a, p) => a + Number(p.n), 0), points: points.map((p) => ({ x: Number(p.x), y: Number(p.y), count: Number(p.n) })) };
  }

  /** Share of page views that scrolled at least pct % of the page. */
  async scroll(orgId: string, projectId: string, pattern: string, q: { dateFrom?: string; dateTo?: string }) {
    const d = dayRange(q.dateFrom, q.dateTo);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ y: number; n: number }[]>(sql`
      SELECT y, sum(count)::int AS n FROM heatmap_aggregates
      WHERE project_id = ${projectId}::uuid AND kind = 'scroll' AND day BETWEEN ${d.from}::date AND ${d.to}::date AND url_pattern ~ ${globToRegex(pattern)}::text
      GROUP BY y`));
    const total = rows.reduce((a, r) => a + Number(r.n), 0);
    const depth = Array.from({ length: 21 }, (_, i) => {
      const pct = i * 5;
      const reached = rows.filter((r) => Number(r.y) >= pct).reduce((a, r) => a + Number(r.n), 0);
      return { pct, reached, share: total ? reached / total : 0 };
    });
    return { urlPattern: pattern, total, depth };
  }

  async pages(orgId: string, projectId: string, q: { dateFrom?: string; dateTo?: string }) {
    const d = dayRange(q.dateFrom, q.dateTo);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ url_pattern: string; clicks: number; views: number }[]>(sql`
      SELECT url_pattern, (sum(count) FILTER (WHERE kind = 'click'))::int AS clicks, (sum(count) FILTER (WHERE kind = 'scroll'))::int AS views
      FROM heatmap_aggregates WHERE project_id = ${projectId}::uuid AND day BETWEEN ${d.from}::date AND ${d.to}::date
      GROUP BY url_pattern ORDER BY clicks DESC NULLS LAST, url_pattern LIMIT 200`));
    return rows.map((r) => ({ urlPattern: r.url_pattern, clicks: Number(r.clicks ?? 0), pageViewsWithScroll: Number(r.views ?? 0) }));
  }

  async frustration(orgId: string, projectId: string, q: { dateFrom?: string; dateTo?: string }, limit: number) {
    const scope = await this.analytics.scope(projectId, orgId);
    return this.analytics.store.frustration(scope, resolveFilters({ dateFrom: q.dateFrom, dateTo: q.dateTo }), limit);
  }

  /**
   * Latest DOM snapshot usable as the heatmap background: a replay of the page, and the chunk holding a rrweb
   * FullSnapshot (type 2) at or before the page view. The player renders it; the heatmap overlays on top.
   */
  async snapshot(orgId: string, projectId: string, pattern: string) {
    const scope = await this.analytics.scope(projectId, orgId);
    for (const c of await this.analytics.store.pageSessions(scope, pattern, 5)) {
      const chunks = await this.prisma.withOrg(orgId, (tx) => tx.replayChunk.findMany({
        where: { projectId, sessionId: c.sessionId, kind: 'dom' }, orderBy: { seq: 'asc' }, select: { seq: true, s3Key: true, firstTs: true },
      }));
      const at = Date.parse(c.ts);
      let i = chunks.findLastIndex((k) => k.firstTs.getTime() <= at);
      for (let tries = 0; i >= 0 && tries < 6; i--, tries++) {
        if (await this.hasFullSnapshot(chunks[i].s3Key)) return { sessionId: c.sessionId, seq: chunks[i].seq, url: c.path, pageViewAt: c.ts };
      }
    }
    throw new NotFoundException('No replay snapshot available for this page');
  }

  private async hasFullSnapshot(key: string): Promise<boolean> {
    try {
      const res = await this.s3.client.send(new GetObjectCommand({ Bucket: this.s3.bucket, Key: key }));
      let buf = Buffer.from(await res.Body!.transformToByteArray());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      const events = (JSON.parse(buf.toString('utf8')) as { events?: { type?: number }[] }).events ?? [];
      return events.some((e) => e.type === 2);
    } catch (e) {
      this.log.warn(`snapshot chunk ${key}: ${(e as Error).message}`);
      return false;
    }
  }
}
