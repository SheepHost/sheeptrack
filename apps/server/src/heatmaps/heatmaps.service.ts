import { GetObjectCommand } from '@aws-sdk/client-s3';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { gunzipSync } from 'node:zlib';
import { AnalyticsService, resolveFilters } from '../analytics/analytics.service.js';
import { empty, sql } from '../analytics/sql/common.js';
import { HEATMAP_GRID, type HeatmapDevice } from '../analytics/sql/events.js';
import { runLocked } from '../core/lock.js';
import { PrismaService } from '../core/prisma.service.js';
import { heatPathRegex, showTarget, snapshotCandidates } from './heatmaps.lib.js';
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
        INSERT INTO heatmap_aggregates (project_id, organization_id, url_pattern, day, kind, device, x, y, count)
        SELECT ${projectId}::uuid, ${orgId}::uuid, r.u, ${day}::date, r.k, r.d, r.x, r.y, r.n
        FROM unnest(${rows.map((r) => r.urlPattern)}::text[], ${rows.map((r) => r.kind)}::text[], ${rows.map((r) => r.device)}::text[], ${rows.map((r) => r.x)}::int[], ${rows.map((r) => r.y)}::int[], ${rows.map((r) => r.count)}::bigint[])
             AS r(u, k, d, x, y, n)`;
    });
    return rows.length;
  }

  /** Daily job: yesterday (project timezone) for every project; 2 days back too, to catch late events. */
  @Cron('0 30 2 * * *')
  aggregateAll() {
    return runLocked(this.log, 'heatmaps.aggregate', async () => {
      for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, timezone: true } })) {
        for (const back of [1, 2]) {
          try { await this.aggregateDay(p.organizationId, p.id, localDay(p.timezone, back)); } catch (e) { this.log.error(`project ${p.id}: ${(e as Error).message}`); }
        }
      }
    });
  }

  /**
   * Click bins of a page. `device` keeps one layout (desktop | mobile); without it the bins of every device are summed, which only
   * makes sense for a page that looks the same everywhere. `devices` = clicks per device in the period, to tell the viewer where
   * the data is.
   */
  async clicks(orgId: string, projectId: string, pattern: string, q: { dateFrom?: string; dateTo?: string; device?: HeatmapDevice }) {
    const d = dayRange(q.dateFrom, q.dateTo);
    const re = heatPathRegex(pattern);
    const dev = q.device ? sql`AND device = ${q.device}::text` : empty;
    const [points, perDevice] = await this.prisma.withOrg(orgId, async (tx) => [
      await tx.$queryRaw<{ x: number; y: number; n: number }[]>(sql`
        SELECT x, y, sum(count)::int AS n FROM heatmap_aggregates
        WHERE project_id = ${projectId}::uuid AND kind = 'click' AND day BETWEEN ${d.from}::date AND ${d.to}::date AND url_pattern ~ ${re}::text ${dev}
        GROUP BY x, y ORDER BY n DESC, x, y LIMIT 5000`),
      await tx.$queryRaw<{ device: HeatmapDevice; n: number }[]>(sql`
        SELECT device, sum(count)::int AS n FROM heatmap_aggregates
        WHERE project_id = ${projectId}::uuid AND kind = 'click' AND day BETWEEN ${d.from}::date AND ${d.to}::date AND url_pattern ~ ${re}::text
        GROUP BY device`),
    ] as const);
    const devices = { desktop: 0, mobile: 0 };
    for (const r of perDevice) if (r.device in devices) devices[r.device] = Number(r.n);
    return { urlPattern: pattern, device: q.device ?? null, grid: HEATMAP_GRID, total: points.reduce((a, p) => a + Number(p.n), 0), devices, points: points.map((p) => ({ x: Number(p.x), y: Number(p.y), count: Number(p.n) })) };
  }

  /** Share of page views that scrolled at least pct % of the page. */
  async scroll(orgId: string, projectId: string, pattern: string, q: { dateFrom?: string; dateTo?: string; device?: HeatmapDevice }) {
    const d = dayRange(q.dateFrom, q.dateTo);
    const dev = q.device ? sql`AND device = ${q.device}::text` : empty;
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ y: number; n: number }[]>(sql`
      SELECT y, sum(count)::int AS n FROM heatmap_aggregates
      WHERE project_id = ${projectId}::uuid AND kind = 'scroll' AND day BETWEEN ${d.from}::date AND ${d.to}::date AND url_pattern ~ ${heatPathRegex(pattern)}::text ${dev}
      GROUP BY y`));
    const total = rows.reduce((a, r) => a + Number(r.n), 0);
    const depth = Array.from({ length: 21 }, (_, i) => {
      const pct = i * 5;
      const reached = rows.filter((r) => Number(r.y) >= pct).reduce((a, r) => a + Number(r.n), 0);
      return { pct, reached, share: total ? reached / total : 0 };
    });
    return { urlPattern: pattern, device: q.device ?? null, total, depth };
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
   * Latest DOM snapshot usable as the heatmap background: a replay of the page, the chunk holding a rrweb FullSnapshot (type 2) taken
   * before or during the page view, and the moment to show (`showSeq` = last chunk to load, `showAt` = time to seek to). With
   * `device`, a page view made on that kind of device, so the page is laid out like the clicks drawn on it.
   */
  async snapshot(orgId: string, projectId: string, pattern: string, device?: HeatmapDevice) {
    const scope = await this.analytics.scope(projectId, orgId);
    for (const c of await this.analytics.store.pageSessions(scope, heatPathRegex(pattern), 5, device)) {
      const chunks = await this.prisma.withOrg(orgId, (tx) => tx.replayChunk.findMany({
        where: { projectId, sessionId: c.sessionId, kind: 'dom' }, orderBy: { seq: 'asc' }, select: { seq: true, s3Key: true, firstTs: true },
      }));
      const at = Date.parse(c.ts), until = c.until ? Date.parse(c.until) : null;
      for (const i of snapshotCandidates(chunks, at, until)) {
        const snapTs = await this.fullSnapshotTs(chunks[i].s3Key, until);
        if (snapTs === null) continue;
        const { showSeq, showAt } = showTarget(chunks, i, snapTs, at, until);
        if (Number.isNaN(new Date(showAt).getTime())) continue; // timestamp outside the Date range in a stored body
        return { sessionId: c.sessionId, seq: chunks[i].seq, showSeq, showAt: new Date(showAt).toISOString(), url: c.path, href: c.href, pageViewAt: c.ts };
      }
    }
    throw new NotFoundException('No replay snapshot available for this page');
  }

  /** Timestamp of the last rrweb FullSnapshot in a chunk taken before `until` (the next page view, null = none), null when there
   *  is none (or the chunk is unreadable). A later snapshot of the next page does not hide an earlier usable one. */
  private async fullSnapshotTs(key: string, until: number | null): Promise<number | null> {
    try {
      const res = await this.s3.client.send(new GetObjectCommand({ Bucket: this.s3.bucket, Key: key }));
      let buf = Buffer.from(await res.Body!.transformToByteArray());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      const events = (JSON.parse(buf.toString('utf8')) as { events?: { type?: number; timestamp?: number }[] }).events ?? [];
      const snap = events.findLast((e) => e.type === 2 && typeof e.timestamp === 'number' && Number.isFinite(e.timestamp) && (until === null || e.timestamp < until));
      return snap ? snap.timestamp! : null;
    } catch (e) {
      this.log.warn(`snapshot chunk ${key}: ${(e as Error).message}`);
      return null;
    }
  }
}
