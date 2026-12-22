import { GetObjectCommand } from '@aws-sdk/client-s3';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { localDay } from '../core/timezone.js';
import { AnalyticsService, resolveFilters } from '../analytics/analytics.service.js';
import { empty, sql } from '../analytics/sql/common.js';
import { HEATMAP_GRID, type HeatmapDevice } from '../analytics/sql/events.js';
import { runLocked } from '../core/lock.js';
import { TtlCache } from '../ingest/ingest.lib.js';
import { PrismaService } from '../core/prisma.service.js';
import { heatPathRegex, showTarget, snapshotCandidates } from './heatmaps.lib.js';
import { S3Service } from '../core/s3.service.js';

const gunzipAsync = promisify(gunzip);
/** How long a found snapshot is reused: the same page is asked for again and again while its heatmap is on screen. */
export const SNAPSHOT_TTL_MS = 60_000;
/** Today's and yesterday's bins are rebuilt when a heatmap is read, at most this often per project: a new site sees its first clicks within minutes. */
export const FRESH_TTL_MS = 120_000;

export interface HeatmapSnapshot { sessionId: string; seq: number; showSeq: number; showAt: string; url: string; href: string; pageViewAt: string }

/**
 * Inclusive day range, same rules as resolveFilters (default last 30 days, at most 400) except that from = to is one day. The aggregates are
 * per day of the project's zone: a bound given as an instant names the day it falls on there (`to` is exclusive), a plain date is that day.
 */
export function dayRange(tz: string, from?: string, to?: string, now = new Date()) {
  const isDay = (v?: string): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const t = to ? new Date(to) : now;
  const f = from ? new Date(from) : new Date(t.getTime() - 30 * 86400_000);
  if (!(f <= t)) throw new BadRequestException('dateFrom must be before dateTo');
  const first = isDay(from) ? from : localDay(f, !from && isDay(to) ? 'UTC' : tz); // 30 days before a plain date: plain dates too
  const last = isDay(to) ? to : localDay(to ? new Date(t.getTime() - 1) : t, tz);
  if (Date.parse(last) - Date.parse(first) > 400 * 86400_000) throw new BadRequestException('Period is limited to 400 days');
  return { from: first, to: last < first ? first : last };
}

@Injectable()
export class HeatmapsService {
  private readonly log = new Logger('HeatmapsService');
  /** Per (project, page regex, device); found snapshots only: a page nobody replayed yet is looked up again, the replay may have just arrived. */
  private readonly snapshots = new TtlCache<HeatmapSnapshot | null>(SNAPSHOT_TTL_MS);
  private readonly fresh = new TtlCache<true>(FRESH_TTL_MS);
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly s3: S3Service) {}

  /**
   * Period of a heatmap, with the recent days brought up to date first: the nightly job only closes them. Older days come from the job.
   * Concurrent readers of a project share one rebuild. A failed rebuild is logged and the stored bins are served.
   */
  private async period(orgId: string, projectId: string, q: { dateFrom?: string; dateTo?: string }) {
    const { tz } = await this.analytics.scope(projectId, orgId);
    const d = dayRange(tz, q.dateFrom, q.dateTo);
    this.fresh.sweep();
    for (const back of [1, 0]) {
      const day = localDay(new Date(Date.now() - back * 86400_000), tz);
      if (day < d.from || day > d.to) continue;
      try {
        await this.fresh.get(`${orgId}\u0000${projectId}\u0000${day}`, async () => { await this.aggregateDay(orgId, projectId, day); return true as const; });
      } catch (e) { this.log.warn(`refresh of ${day}, project ${projectId}: ${(e as Error).message}`); }
    }
    return d;
  }

  /**
   * (Re)builds one local day of aggregates; idempotent. A day whose events retention may already have started to purge (its start is
   * older than the project's events retention) is never rebuilt over existing aggregates: the rebuild would only see what is left and
   * replace complete counts by partial ones (retention of 1-2 days against the daily re-aggregation of days -1 and -2).
   */
  async aggregateDay(orgId: string, projectId: string, day: string): Promise<number> {
    const scope = await this.analytics.scope(projectId, orgId);
    const { retentionEventsDays } = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { retentionEventsDays: true } });
    const oldestWhole = new Date(Date.now() - retentionEventsDays * 86400_000);
    const [{ keep }] = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ keep: boolean }[]>`
      SELECT (((${day}::date)::timestamp AT TIME ZONE ${scope.tz}::text) < ${oldestWhole}::timestamptz
              AND EXISTS (SELECT 1 FROM heatmap_aggregates WHERE project_id = ${projectId}::uuid AND day = ${day}::date)) AS keep`);
    if (keep) return 0;
    const rows = await this.analytics.store.heatmapDay(scope, day);
    await this.prisma.withOrg(orgId, async (tx) => {
      // Two rebuilds of a day (the job, a reader on another instance) would insert the same bins twice: one at a time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.heatmap.${projectId}.${day}`}))`;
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

  /** Daily job: closes yesterday (project timezone) for every project; 2 days back too, to catch late events. */
  @Cron('0 30 2 * * *')
  aggregateAll() {
    return runLocked(this.log, 'heatmaps.aggregate', async () => {
      for (const p of await this.prisma.project.findMany({ select: { id: true, organizationId: true, timezone: true } })) {
        for (const back of [1, 2]) {
          try { await this.aggregateDay(p.organizationId, p.id, localDay(new Date(Date.now() - back * 86400_000), p.timezone)); } catch (e) { this.log.error(`project ${p.id}: ${(e as Error).message}`); }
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
    const d = await this.period(orgId, projectId, q);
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
    const d = await this.period(orgId, projectId, q);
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
    const d = await this.period(orgId, projectId, q);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ url_pattern: string; clicks: number; views: number }[]>(sql`
      SELECT url_pattern, (sum(count) FILTER (WHERE kind = 'click'))::int AS clicks, (sum(count) FILTER (WHERE kind = 'scroll'))::int AS views
      FROM heatmap_aggregates WHERE project_id = ${projectId}::uuid AND day BETWEEN ${d.from}::date AND ${d.to}::date
      GROUP BY url_pattern ORDER BY clicks DESC NULLS LAST, url_pattern LIMIT 200`));
    return rows.map((r) => ({ urlPattern: r.url_pattern, clicks: Number(r.clicks ?? 0), pageViewsWithScroll: Number(r.views ?? 0) }));
  }

  async frustration(orgId: string, projectId: string, q: { dateFrom?: string; dateTo?: string }, limit: number) {
    const scope = await this.analytics.scope(projectId, orgId);
    return this.analytics.store.frustration(scope, resolveFilters({ dateFrom: q.dateFrom, dateTo: q.dateTo }, scope.tz), limit);
  }

  /**
   * Latest DOM snapshot usable as the heatmap background: a replay of the page, the chunk holding a rrweb FullSnapshot (type 2) taken
   * before or during the page view, and the moment to show (`showSeq` = last chunk to load, `showAt` = time to seek to). With
   * `device`, a page view made on that kind of device, so the page is laid out like the clicks drawn on it.
   * Result kept SNAPSHOT_TTL_MS: finding it reads (and parses) chunk blobs.
   */
  async snapshot(orgId: string, projectId: string, pattern: string, device?: HeatmapDevice): Promise<HeatmapSnapshot> {
    this.snapshots.sweep();
    // The organization is part of the key: a hit skips analytics.scope(), which is what ties the project to the caller's organization.
    const key = `${orgId}\u0000${projectId}\u0000${heatPathRegex(pattern)}\u0000${device ?? ''}`;
    const found = await this.snapshots.get(key, () => this.findSnapshot(orgId, projectId, pattern, device));
    if (!found) {
      this.snapshots.delete(key); // TtlCache keeps null too
      throw new NotFoundException('No replay snapshot available for this page');
    }
    return found;
  }

  private async findSnapshot(orgId: string, projectId: string, pattern: string, device: HeatmapDevice | undefined): Promise<HeatmapSnapshot | null> {
    const scope = await this.analytics.scope(projectId, orgId);
    for (const c of await this.analytics.store.pageSessions(scope, heatPathRegex(pattern), 5, device)) {
      const chunks = await this.prisma.withOrg(orgId, (tx) => tx.replayChunk.findMany({
        where: { projectId, sessionId: c.sessionId, kind: 'dom' }, orderBy: { seq: 'asc' }, select: { seq: true, s3Key: true, firstTs: true, hasFullSnapshot: true },
      }));
      const at = Date.parse(c.ts), until = c.until ? Date.parse(c.until) : null;
      // Only the chunks flagged as checkpoints at ingestion can hold a FullSnapshot: the others are not downloaded. All chunks still serve to find `showSeq`.
      // Two limits of that filter, both accepted:
      // - snapshotCandidates() looks at its 6 chunks before and after on `checkpoints`, so the window covers 6 CHECKPOINTS on each side, not 6 chunks:
      //   on a session with few checkpoints it reaches further back than 6 chunks (up to 6 snapshot downloads per side per session).
      // - Chunks written before the migration of 2026-11-18 (20261118100000_replay_checkpoints) have only seq = 0 flagged (the backfill sets
      //   `has_full_snapshot` on seq 0 alone; no backfill of the others, on purpose). For such a session the only candidate is chunk 0, even for a
      //   page view made long after it: the snapshot found is the first one, and the reader (showSeq) then loads chunks 0..showSeq, which can be many.
      const checkpoints = chunks.filter((k) => k.hasFullSnapshot);
      for (const j of snapshotCandidates(checkpoints, at, until)) {
        const i = chunks.indexOf(checkpoints[j]);
        const snapTs = await this.fullSnapshotTs(chunks[i].s3Key, until);
        if (snapTs === null) continue;
        const { showSeq, showAt } = showTarget(chunks, i, snapTs, at, until);
        if (Number.isNaN(new Date(showAt).getTime())) continue; // timestamp outside the Date range in a stored body
        return { sessionId: c.sessionId, seq: chunks[i].seq, showSeq, showAt: new Date(showAt).toISOString(), url: c.path, href: withoutQuery(c.href), pageViewAt: c.ts };
      }
    }
    return null;
  }

  /** Timestamp of the last rrweb FullSnapshot in a chunk taken before `until` (the next page view, null = none), null when there
   *  is none (or the chunk is unreadable). A later snapshot of the next page does not hide an earlier usable one. */
  private async fullSnapshotTs(key: string, until: number | null): Promise<number | null> {
    try {
      const res = await this.s3.client.send(new GetObjectCommand({ Bucket: this.s3.bucket, Key: key }));
      let buf = Buffer.from(await res.Body!.transformToByteArray());
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = await gunzipAsync(buf); // not gunzipSync: a chunk can inflate to megabytes
      const events = (JSON.parse(buf.toString('utf8')) as { events?: { type?: number; timestamp?: number }[] }).events ?? [];
      const snap = events.findLast((e) => e.type === 2 && typeof e.timestamp === 'number' && Number.isFinite(e.timestamp) && (until === null || e.timestamp < until));
      return snap ? snap.timestamp! : null;
    } catch (e) {
      this.log.warn(`snapshot chunk ${key}: ${(e as Error).message}`);
      return null;
    }
  }
}

/** The recorded URL minus query string and fragment (tokens, e-mails): only the origin and path are needed as the base of the replay's relative URLs. */
function withoutQuery(href: string): string {
  try { const u = new URL(href); u.search = ''; u.hash = ''; return u.toString(); } catch { return href.split(/[?#]/)[0]; }
}
