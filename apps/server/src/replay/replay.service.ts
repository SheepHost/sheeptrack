import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { httpFromDbError } from '../core/db-errors.js';
import { instantOf, isIsoInstant } from '../core/iso.js';
import { isGzip, isObject } from '../ingest/ingest.lib.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { usagePeriod } from '../core/usage.service.js';
import { creditsUsable } from '../billing/credits.js';
import { refuseNamingCohorts } from '../auth/personal-data.js';
import type { TenantStore } from '../core/tenant-context.js';
import { COHORT_IDS, type SessionsQuery } from './dto.js';
import { FRUSTRATED_MIN_SCORE } from './replay-workflow.lib.js';
import { liveSql } from './live.js';
import { forShareLink, isActivity, replayInfo, type ProjectNow } from './replay-status.lib.js';

const SORT_COLUMNS = { startedAt: 'started_at', durationMs: 'duration_ms', errorCount: 'error_count', frustrationScore: 'frustration_score' } as const;
const CAST = { startedAt: 'timestamptz', durationMs: 'int', errorCount: 'int', frustrationScore: 'int' } as const;
/** Events returned with a session: the first half and the last half when there are more (the end of a long session carries its outcome). */
export const MAX_TIMELINE_EVENTS = 5000;
const HEAD_EVENTS = Math.ceil(MAX_TIMELINE_EVENTS / 2);
const TAIL_EVENTS = MAX_TIMELINE_EVENTS - HEAD_EVENTS;
/**
 * Longest a session list statement may run: the filters on events (ILIKE on a URL, an error text) scan a project's events, and Prisma's own
 * 10 s transaction timeout would give up on the client side while PostgreSQL kept scanning. Below that timeout, so the database cancels it.
 */
export const LIST_STATEMENT_TIMEOUT_MS = 8000;
/** Most countries of the `country` filter. */
export const MAX_COUNTRIES = 50;
const likeOf = (v: string) => `%${v.replace(/[\\%_]/g, '\\$&')}%`;

export interface SessionDbRow {
  id: string; distinct_id: string; environment: string; started_at: Date; ended_at: Date; duration_ms: number; entry_url: string | null;
  platform: string | null; os: string | null; app_version: string | null; country: string | null; error_count: number; has_replay: boolean; bytes: bigint;
  rage_clicks: number; dead_clicks: number; error_clicks: number; frustration_score: number; viewed?: boolean | null;
  replay_state?: string | null; replay_refused?: string | null; replay_purged_at?: Date | null; live?: boolean;
}
export const toSession = (r: SessionDbRow) => ({
  id: r.id, distinctId: r.distinct_id, environment: r.environment, startedAt: r.started_at, endedAt: r.ended_at, durationMs: r.duration_ms, entryUrl: r.entry_url,
  platform: r.platform, os: r.os, appVersion: r.app_version, country: r.country, errorCount: r.error_count, hasReplay: r.has_replay, bytes: r.bytes,
  rageClicks: r.rage_clicks, deadClicks: r.dead_clicks, errorClicks: r.error_clicks, frustrationScore: r.frustration_score,
  ...(r.viewed === undefined ? {} : { viewed: r.viewed }),
  ...(r.live === undefined ? {} : { live: r.live }),
});

/** A boolean filter given as 'true' / 'false': the condition, or its negation. */
const yesNo = (value: string, cond: Prisma.Sql) => (value === 'true' ? cond : Prisma.sql`NOT ${cond}`);

/** Behaviour filters look into the session's events, bounded to its time range (uses the (project, name, ts) index). */
const hasEvent = (cond: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM events e WHERE e.project_id = s.project_id AND e.session_id = s.id
      AND e.ts BETWEEN s.started_at - interval '10 minutes' AND s.ended_at + interval '10 minutes' AND ${cond})`;

/** Filters on the session row itself. A saved playlist filter skips the DTO, so the values are checked here too. */
function sessionColumnFilters(q: SessionsQuery): Prisma.Sql[] {
  const where: Prisma.Sql[] = [];
  if (q.from) where.push(Prisma.sql`s.started_at >= ${instantOf(q.from, 'from')}::timestamptz`);
  if (q.to) where.push(Prisma.sql`s.started_at <= ${instantOf(q.to, 'to')}::timestamptz`);
  if (q.durationMin !== undefined) where.push(Prisma.sql`s.duration_ms >= ${q.durationMin}`);
  if (q.durationMax !== undefined) where.push(Prisma.sql`s.duration_ms <= ${q.durationMax}`);
  if (q.country) where.push(countryFilter(q.country));
  const equal: [string | undefined, Prisma.Sql][] = [
    [q.platform, Prisma.sql`s.platform`], [q.os, Prisma.sql`s.os`], [q.distinctId, Prisma.sql`s.distinct_id`],
    [q.appVersion, Prisma.sql`s.app_version`], [q.environment, Prisma.sql`s.environment`],
  ];
  for (const [value, column] of equal) if (value) where.push(Prisma.sql`${column} = ${value}`);
  return [...where, ...sessionFlagFilters(q)];
}

/** `country`: comma-separated codes, at most MAX_COUNTRIES (the DTO checks the query string, not a saved playlist filter). */
function countryFilter(country: string): Prisma.Sql {
  const countries = country.toUpperCase().split(',');
  if (countries.length > MAX_COUNTRIES) throw new BadRequestException(`country takes at most ${MAX_COUNTRIES} codes`);
  return Prisma.sql`s.country = ANY(${countries}::text[])`;
}

/** The yes/no filters on the session row: a replay, errors, frustration, being live. */
function sessionFlagFilters(q: SessionsQuery): Prisma.Sql[] {
  const where: Prisma.Sql[] = [];
  if (q.hasReplay) where.push(Prisma.sql`s.has_replay = ${q.hasReplay === 'true'}`);
  if (q.hasError) where.push(q.hasError === 'true' ? Prisma.sql`s.error_count > 0` : Prisma.sql`s.error_count = 0`);
  if (q.frustrated) where.push(q.frustrated === 'true' ? Prisma.sql`s.frustration_score >= ${FRUSTRATED_MIN_SCORE}` : Prisma.sql`s.frustration_score < ${FRUSTRATED_MIN_SCORE}`);
  if (q.live) where.push(yesNo(q.live, liveSql));
  return where;
}

/** `viewed` needs a signed-in user (`seen` is null for share links and API keys). */
function viewedFilter(viewed: string | undefined, seen: Prisma.Sql | null): Prisma.Sql[] {
  if (!viewed) return [];
  if (!seen) throw new BadRequestException('The viewed filter needs a signed-in user');
  return [yesNo(viewed, seen)];
}

/** The `url` filter, on the full address, or (pathOnly) on the address without its query string and fragment. */
function urlFilter(url: string, pathOnly: boolean): Prisma.Sql {
  const page = Prisma.sql`COALESCE(e.props->>'url', e.props->>'screen')`;
  const matched = pathOnly ? Prisma.sql`split_part(split_part(${page}, '#', 1), '?', 1)` : page;
  return hasEvent(Prisma.sql`e.name IN ('$pageview', '$screen') AND ${matched} ILIKE ${likeOf(url)}`);
}

/** Playlist membership and the filters that look into the session's events. */
function sessionEventFilters(q: SessionsQuery, pathOnlyUrls: boolean): Prisma.Sql[] {
  const where: Prisma.Sql[] = [];
  if (q.playlist) where.push(Prisma.sql`EXISTS (SELECT 1 FROM session_playlist_items i JOIN session_playlists pl ON pl.id = i.playlist_id
      WHERE i.playlist_id = ${q.playlist}::uuid AND pl.project_id = s.project_id AND i.project_id = s.project_id AND i.session_id = s.id)`);
  if (q.device) where.push(hasEvent(Prisma.sql`e.name IN ('$pageview', '$screen') AND e.props->>'device_model' ILIKE ${likeOf(q.device)}`));
  if (q.browser) where.push(hasEvent(Prisma.sql`e.name IN ('$pageview', '$screen') AND e.props->>'browser' ILIKE ${likeOf(q.browser)}`));
  if (q.url) where.push(urlFilter(q.url, pathOnlyUrls));
  if (q.event) where.push(hasEvent(Prisma.sql`e.name = ${q.event}`));
  if (q.errorText) where.push(hasEvent(Prisma.sql`e.name = '$error' AND e.props->>'message' ILIKE ${likeOf(q.errorText)}`));
  if (q.clickedSelector) where.push(hasEvent(Prisma.sql`e.name = '$autocapture' AND e.props->>'selector' = ${q.clickedSelector}`));
  if (q.rageClick) where.push(yesNo(q.rageClick, hasEvent(Prisma.sql`e.name = '$rageclick'`)));
  if (q.errorClick) where.push(yesNo(q.errorClick, hasEvent(Prisma.sql`e.name = '$errorclick'`)));
  if (q.flag) {
    const i = q.flag.indexOf('=');
    if (i < 1) throw new BadRequestException('flag must be "key=value"'); // the DTO checks it for the query string, not a saved playlist filter
    where.push(hasEvent(Prisma.sql`e.name = '$feature_flag_called' AND e.props->>'flag' = ${q.flag.slice(0, i)} AND COALESCE(e.props->>'variant', e.props->>'enabled') = ${q.flag.slice(i + 1)}`));
  }
  return where;
}

/** Ids of a cohort filter. A saved playlist filter skips the DTO, so the value is checked here too. */
function cohortIdsOf(value: string | undefined, name: string): string[] {
  if (!value) return [];
  if (!COHORT_IDS.test(value)) throw new BadRequestException(`${name} takes at most 20 cohort ids, separated by commas`);
  return value.split(',');
}

/** Above this many ids of people, the cohort is read by the list query itself instead of being passed to it. */
export const COHORT_IDS_INLINE = 5000;

/**
 * Sessions of the members of `ids` (or, with `exclude`, of everybody else). A session keeps the id it was recorded with, a cohort the unified
 * one: the members are turned into every id they were seen under. For a small cohort these ids are read first and given as an array, so
 * the planner knows how few sessions they have and starts from (project_id, distinct_id). For a large one the subquery stays in the
 * statement, hashed once (`IS TRUE` keeps it from becoming a join planned on a wrong estimate), and the list is walked from its latest session.
 */
async function cohortFilter(tx: Tx, projectId: string, ids: string[], exclude: boolean): Promise<Prisma.Sql[]> {
  if (!ids.length) return [];
  // Only cohorts of this project: an id of another project's cohort (same organization, so RLS allows it) matches nobody.
  const members = Prisma.sql`cohort_members m JOIN cohorts co ON co.id = m.cohort_id AND co.project_id = ${projectId}::uuid`;
  const seenAs = Prisma.sql`SELECT m.distinct_id AS id FROM ${members} WHERE m.cohort_id = ANY(${ids}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM identity_links il WHERE il.project_id = ${projectId}::uuid AND il.anonymous_id = m.distinct_id)
      UNION ALL SELECT il.anonymous_id FROM ${members} JOIN identity_links il ON il.project_id = ${projectId}::uuid AND il.distinct_id = m.distinct_id
      WHERE m.cohort_id = ANY(${ids}::uuid[])`;
  const few = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM (${seenAs}) p LIMIT ${COHORT_IDS_INLINE + 1}`;
  if (few.length <= COHORT_IDS_INLINE) {
    const people = few.map((r) => r.id);
    return [exclude ? Prisma.sql`s.distinct_id <> ALL(${people}::text[])` : Prisma.sql`s.distinct_id = ANY(${people}::text[])`];
  }
  await tx.$executeRaw`SELECT set_config('work_mem', '64MB', true)`; // 100,000 members and their aliases must fit, or the subquery is not hashed
  return [exclude ? Prisma.sql`s.distinct_id NOT IN (${seenAs})` : Prisma.sql`(s.distinct_id IN (${seenAs})) IS TRUE`];
}

/** Keyset pagination: rows after (or before, descending) the cursor's sort value and id. */
function cursorFilter(cursor: string, sort: keyof typeof SORT_COLUMNS, order: SessionsQuery['order'], col: Prisma.Sql): Prisma.Sql {
  const c = decodeCursor(cursor);
  // Numeric sorts are int columns: a ten-digit value above 2^31-1 would fail the cast in PostgreSQL instead of here.
  const valid = sort === 'startedAt' ? isIsoInstant(c.v) : /^\d{1,10}$/.test(c.v) && Number(c.v) <= 2147483647;
  if (!valid) throw new BadRequestException('Invalid cursor');
  const cmp = order === 'asc' ? Prisma.sql`>` : Prisma.sql`<`;
  return Prisma.sql`(${col}, s.id) ${cmp} (${c.v}::${Prisma.raw(CAST[sort])}, ${c.id})`;
}

/** Read side of replay (FR-RPW-07/08/16). Every method takes the organization explicitly: the share-link module calls them without a session. */
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Chunk bytes shaped for a client: gzip when it accepts it, plain JSON otherwise. Stored gzip is passed through; conversion only when the shapes differ. */
export async function chunkForClient(blob: { data: Buffer; gzipped: boolean }, acceptsGzip: boolean): Promise<{ data: Buffer; gzipped: boolean }> {
  if (blob.gzipped === acceptsGzip) return blob;
  return { data: acceptsGzip ? await gzipAsync(blob.data) : await gunzipAsync(blob.data), gzipped: acceptsGzip };
}

@Injectable()
export class ReplayService {
  private readonly log = new Logger('ReplayService');

  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly entitlements: EntitlementsService) {}

  /** For a role without view_personal_data: a cohort that singles people out cannot filter the list. */
  refuseNamingCohorts(t: TenantStore, projectId: string, q: SessionsQuery): Promise<void> {
    return refuseNamingCohorts(this.prisma, t.orgId!, projectId, { cohortIds: cohortIdsOf(q.cohortIds, 'cohortIds'), excludeCohortIds: cohortIdsOf(q.excludeCohortIds, 'excludeCohortIds') }, t);
  }

  /**
   * `userId` (dashboard users only) adds `viewed` to each row and enables the `viewed` filter; share links and API keys pass none.
   * `pathOnlyUrls` (custom role without view_personal_data): the `url` filter matches the address without its query string and
   * fragment, which often carry e-mails or tokens, so it cannot probe them one guess at a time.
   * `live` adds whether the visit is happening now; share links do not ask for it.
   */
  async list(orgId: string, projectId: string, q: SessionsQuery, userId?: string, opts: { pathOnlyUrls?: boolean; live?: boolean } = {}) {
    const sort = q.sort ?? 'startedAt';
    const dir = q.order === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const col = Prisma.raw(`s.${SORT_COLUMNS[sort]}`); // whitelisted above, never user text
    const limit = q.limit ?? 50;
    const seen = userId ? Prisma.sql`EXISTS (SELECT 1 FROM session_views v WHERE v.project_id = s.project_id AND v.user_id = ${userId}::uuid AND v.session_id = s.id)` : null;
    const where: Prisma.Sql[] = [
      Prisma.sql`s.project_id = ${projectId}::uuid`,
      ...sessionColumnFilters(q),
      ...viewedFilter(q.viewed, seen),
      ...sessionEventFilters(q, !!opts.pathOnlyUrls),
    ];
    if (q.cursor) where.push(cursorFilter(q.cursor, sort, q.order, col));
    const kept = cohortIdsOf(q.cohortIds, 'cohortIds'), dropped = cohortIdsOf(q.excludeCohortIds, 'excludeCohortIds');
    const rows = await this.prisma.withOrg(orgId, async (tx) => {
      where.push(...await cohortFilter(tx, projectId, kept, false), ...await cohortFilter(tx, projectId, dropped, true));
      return tx.$queryRaw<SessionDbRow[]>`
      SELECT s.id, s.distinct_id, s.environment, s.started_at, s.ended_at, s.duration_ms, s.entry_url, s.platform, s.os, s.app_version,
             s.country, s.error_count, s.has_replay, s.bytes, s.rage_clicks, s.dead_clicks, s.error_clicks, s.frustration_score,
             ${seen ?? Prisma.sql`NULL::boolean`} AS viewed${opts.live ? Prisma.sql`, ${liveSql} AS live` : Prisma.empty}
      FROM sessions s WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY ${col} ${dir}, s.id ${dir} LIMIT ${limit + 1}`;
    }, { statementTimeoutMs: LIST_STATEMENT_TIMEOUT_MS })
      .catch((e: unknown) => { throw httpFromDbError(e) ?? e; });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const value = last && (sort === 'startedAt' ? last.started_at.toISOString() : String(last[SORT_COLUMNS[sort] as 'duration_ms' | 'error_count' | 'frustration_score']));
    return { items: page.map((r) => toSession(userId ? r : { ...r, viewed: undefined })), nextCursor: rows.length > limit && last ? encodeCursor(value, last.id) : null };
  }

  /**
   * Session metadata + the events of the session for the player timeline (clicks, errors, network, console, custom), in time order.
   * Past MAX_TIMELINE_EVENTS the first and the last halves are returned and the middle is left out: `truncated`, `totalEvents` and
   * `omitted` (count, and the events at the cut: `events[afterIndex]` is the last one before the gap, `from`/`to` bound the missing period) say so.
   *
   * Three reads: the count, which says whether the session fits (one read of at most MAX_TIMELINE_EVENTS rows) or not (a head of HEAD_EVENTS
   * rows and a tail of TAIL_EVENTS rows: the rows of the middle, props included, are never read). They run in separate snapshots (READ COMMITTED:
   * `withOrg` has no isolation option), so concurrent writes can slip in between:
   * - events INSERTED after the count land in the tail and cannot overlap the head (the two ranges are 2500 rows each, and past 5000 rows
   *   there is a middle): no duplicate, but `totalEvents` and `omitted.count` are off by the number of events inserted meanwhile (the same
   *   goes for a few deletions that leave the session above 5000 rows);
   * - events DELETED after the count (session removal, retention purge) can shrink the session under 5000 rows: head and tail then overlap.
   *   The tail is cleaned of the head's ids, and since both ends met nothing is left out: no `omitted`, `totalEvents` is what was read.
   */
  async detail(orgId: string, projectId: string, id: string, opts: { share?: boolean } = {}) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const [s] = await tx.$queryRaw<SessionDbRow[]>`SELECT s.*${opts.share ? Prisma.empty : Prisma.sql`, ${liveSql} AS live`} FROM sessions s WHERE s.project_id = ${projectId}::uuid AND s.id = ${id}`;
      if (!s) throw new NotFoundException('Session not found');
      type Ev = { id: string; ts: Date; name: string; distinct_id: string; props: unknown };
      const where = Prisma.sql`project_id = ${projectId}::uuid AND session_id = ${id} AND ts BETWEEN ${s.started_at}::timestamptz - interval '10 minutes' AND ${s.ended_at}::timestamptz + interval '10 minutes'`;
      const [{ n }] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM events WHERE ${where}`;
      let events: Ev[], omitted: { count: number; afterIndex: number; from: Date; to: Date } | null = null, total: number;
      if (n <= MAX_TIMELINE_EVENTS) {
        // Events inserted since the count can push this past the limit by a few rows: capped, the next call reports the cut.
        events = await tx.$queryRaw<Ev[]>`SELECT id, ts, name, distinct_id, props FROM events WHERE ${where} ORDER BY ts, id LIMIT ${MAX_TIMELINE_EVENTS}`;
        total = events.length;
      } else {
        const head = await tx.$queryRaw<Ev[]>`SELECT id, ts, name, distinct_id, props FROM events WHERE ${where} ORDER BY ts, id LIMIT ${HEAD_EVENTS}`;
        const tailDesc = await tx.$queryRaw<Ev[]>`SELECT id, ts, name, distinct_id, props FROM events WHERE ${where} ORDER BY ts DESC, id DESC LIMIT ${TAIL_EVENTS}`;
        const seen = new Set(head.map((e) => e.id));
        const tail = tailDesc.reverse().filter((e) => !seen.has(e.id));
        events = [...head, ...tail];
        if (!tail.length || tail.length < tailDesc.length) {
          total = events.length; // the two ends met (events deleted since the count), or nothing is left: all there is is there
        } else {
          total = Math.max(n, events.length);
          const count = total - events.length;
          if (count > 0 && head.length && tail.length) omitted = { count, afterIndex: head.length - 1, from: head[head.length - 1].ts, to: tail[0].ts };
        }
      }
      const chunks = await tx.$queryRaw<{ seq: number; first_ts: Date; last_ts: Date; has_full_snapshot: boolean }[]>`
        SELECT seq, first_ts, last_ts, has_full_snapshot FROM replay_chunks WHERE project_id = ${projectId}::uuid AND session_id = ${id} ORDER BY seq`;
      // What the visitor did, for the coverage check: the first and the last of the events read (a long session keeps both ends).
      const acts = events.filter((e) => isActivity(e.name));
      const activity = acts.length ? { first: acts[0].ts, last: acts[acts.length - 1].ts } : null;
      // A share link gets the status only, and never reads the project's settings or usage for it.
      const info = await replayInfo(
        { replayState: s.replay_state ?? null, replayRefused: s.replay_refused ?? null, replayPurgedAt: s.replay_purged_at ?? null },
        chunks.map((c) => ({ seq: c.seq, firstTs: c.first_ts, lastTs: c.last_ts, hasFullSnapshot: c.has_full_snapshot })),
        activity, opts.share ? null : () => this.projectNow(tx, orgId, projectId, s));
      const replay = opts.share ? forShareLink(info) : info;
      return {
        session: toSession(s),
        events: events.map((e) => ({ id: e.id, ts: e.ts, name: e.name, distinctId: e.distinct_id, props: e.props })),
        truncated: omitted !== null, totalEvents: total, omitted, replay,
      };
    });
  }

  /**
   * The project as it is now, for the likely causes of a session without replay and without a recorded reason: replay switch,
   * sample rate, triggers, published banner, and whether a replay quota (org plan or project) was full in the month the session started.
   * The plan limits are today's: a plan changed since then is not taken into account.
   */
  protected async projectNow(tx: Prisma.TransactionClient, orgId: string, projectId: string, s: SessionDbRow): Promise<ProjectNow> {
    const p = await tx.project.findFirst({ where: { id: projectId, organizationId: orgId }, include: { organization: { include: { plan: true } } } });
    if (!p) throw new NotFoundException('Project not found');
    const replay = isObject(p.settings) && isObject(p.settings.replay) ? p.settings.replay : {};
    const t = isObject(replay.triggers) ? replay.triggers : {};
    const triggers = t.on_error === true || (Array.isArray(t.events) && t.events.length > 0) || (Array.isArray(t.url_patterns) && t.url_patterns.length > 0);
    const banner = await tx.consentConfig.findFirst({ where: { projectId, publishedAt: { not: null } }, orderBy: { version: 'desc' }, select: { settings: true } });
    const period = usagePeriod(s.started_at);
    const limits = await this.entitlements.limitsFor(p.organization);
    const [org, project] = await Promise.all([
      tx.orgUsage.findMany({ where: { organizationId: orgId, period, metric: { in: ['replay_sessions', 'replay_bytes'] } }, select: { metric: true, value: true } }),
      p.replayQuotaMonth === null ? null : tx.projectUsage.findUnique({ where: { projectId_period_metric: { projectId, period, metric: 'replay_sessions' } }, select: { value: true } }),
    ]);
    const used = (m: string) => Number(org.find((r) => r.metric === m)?.value ?? 0);
    const over = (v: number, max: number | null | undefined) => max !== undefined && max !== null && v >= max;
    return {
      replayEnabled: replay.enabled !== false,
      sampleRate: p.replaySampleRate,
      triggers,
      banner: !!banner && (banner.settings as { enabled?: boolean } | null)?.enabled !== false, // same rule as the ingestion's consent config
      // On credits the plan quotas do not stop replays (usage past them is paid in points); the project's own quota still does.
      quotaFull: (!(this.entitlements.hosted && creditsUsable(p.organization))
          && (over(used('replay_sessions'), limits.replay_sessions_per_month) || over(used('replay_bytes'), limits.replay_bytes_per_month)))
        || over(Number(project?.value ?? 0), p.replayQuotaMonth),
      mobile: s.platform === 'android' || s.platform === 'ios',
    };
  }

  /** [{ seq, kind, bytes, firstTs, lastTs, hasFullSnapshot }] in playback order; hasFullSnapshot marks the chunks playback can start from. */
  async chunks(orgId: string, projectId: string, id: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      if (!(await tx.session.findUnique({ where: { projectId_id: { projectId, id } }, select: { id: true } }))) throw new NotFoundException('Session not found');
      return tx.replayChunk.findMany({ where: { projectId, sessionId: id }, orderBy: { seq: 'asc' }, select: { seq: true, kind: true, bytes: true, firstTs: true, lastTs: true, hasFullSnapshot: true } });
    });
  }

  /**
   * One chunk blob, read from S3 by the API (no signed URL leaves the server), with whether the bytes are gzip. Chunks are stored gzipped, so the
   * stored bytes are returned untouched; some stores (RustFS) hand back an object written with Content-Encoding: gzip already inflated, then
   * `gzipped` is false. Bounded by LIMITS.replayChunkBytes.
   */
  async chunkBlob(orgId: string, projectId: string, id: string, seq: number): Promise<{ data: Buffer; gzipped: boolean }> {
    const chunk = await this.prisma.withOrg(orgId, (tx) => tx.replayChunk.findUnique({ where: { projectId_sessionId_seq: { projectId, sessionId: id, seq } }, select: { s3Key: true } }));
    if (!chunk) throw new NotFoundException('Chunk not found');
    let blob: Buffer;
    try {
      blob = await this.s3.get(chunk.s3Key);
    } catch (err) {
      // Only a missing object is a 404; a storage outage must not look like a hole in the recording (the player would skip it silently).
      const name = (err as { name?: string }).name;
      if (name === 'NoSuchKey' || name === 'NotFound' || (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) throw new NotFoundException('Chunk blob not found');
      this.log.error(`replay chunk ${chunk.s3Key}: storage error: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Replay storage unavailable');
    }
    return { data: blob, gzipped: isGzip(blob) };
  }

  /** The chunk as gzip bytes, whatever the store returned. */
  async chunkGzip(orgId: string, projectId: string, id: string, seq: number): Promise<Buffer> {
    const { data, gzipped } = await this.chunkBlob(orgId, projectId, id, seq);
    return gzipped ? data : gzipAsync(data);
  }

  /** Deletes the session, its chunks (rows then blobs) and its events. */
  async remove(orgId: string, projectId: string, id: string) {
    const keys = await this.prisma.withOrg(orgId, async (tx) => {
      const [s] = await tx.$queryRaw<SessionDbRow[]>`SELECT * FROM sessions WHERE project_id = ${projectId}::uuid AND id = ${id}`;
      if (!s) throw new NotFoundException('Session not found');
      const chunks = await tx.replayChunk.findMany({ where: { projectId, sessionId: id }, select: { s3Key: true } });
      await tx.replayChunk.deleteMany({ where: { projectId, sessionId: id } });
      await tx.$executeRaw`DELETE FROM events WHERE project_id = ${projectId}::uuid AND session_id = ${id}
        AND ts BETWEEN ${s.started_at}::timestamptz - interval '1 day' AND ${s.ended_at}::timestamptz + interval '1 day'`;
      await tx.session.delete({ where: { projectId_id: { projectId, id } } });
      // links to it open nothing any more: not left "active" in the settings
      await tx.shareLink.updateMany({ where: { projectId, targetKind: 'replay', targetId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      return chunks.map((c) => c.s3Key);
    });
    for (let i = 0; i < keys.length; i += 1000) {
      try {
        await this.s3.client.send(new DeleteObjectsCommand({ Bucket: this.s3.bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      } catch (e) {
        this.log.error(`S3 delete failed for session ${id} (left for the reconciliation job): ${(e as Error).message}`);
      }
    }
    return { deletedChunks: keys.length };
  }
}

const encodeCursor = (v: string, id: string) => Buffer.from(JSON.stringify([v, id])).toString('base64url');
function decodeCursor(c: string): { v: string; id: string } {
  try {
    const [v, id] = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
    if (typeof v === 'string' && typeof id === 'string') return { v, id };
  } catch { /* falls through */ }
  throw new BadRequestException('Invalid cursor');
}
