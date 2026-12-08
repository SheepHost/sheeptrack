import { isIsoInstant } from '../../core/iso.js';
import { FROM_EVENTS, QueryError, UID, empty, num, numericProp, pathSql, sql, whereSql, type Filters, type Run, type Scope } from './common.js';

export interface EventRow { id: string; ts: string; name: string; distinctId: string; personId: string; sessionId: string | null; environment: string; props: Record<string, unknown> }
export interface ListSpec { filters: Filters; name?: string; distinctId?: string; sessionId?: string; cursor?: string; limit: number }

type Raw = { id: string; ts: Date; name: string; distinct_id: string; uid: string; session_id: string | null; environment: string; props: Record<string, unknown> };
const toRow = (r: Raw): EventRow => ({ id: r.id, ts: new Date(r.ts).toISOString(), name: r.name, distinctId: r.distinct_id, personId: r.uid, sessionId: r.session_id, environment: r.environment, props: r.props });
const COLS = sql`e.id::text AS id, e.ts, e.name, e.distinct_id, ${UID} AS uid, e.session_id, e.environment, e.props`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Events of one person, written so that the (project_id, distinct_id, ts) index applies: `UID = x` hides the column behind a
 * COALESCE over the identity join. The person's raw ids are the anonymous ids merged into it, plus the id itself when it is not
 * merged into someone else (then the unified id of its events is another one, as in UID).
 */
const personSql = (s: Scope, id: string) => sql`e.distinct_id = ANY(ARRAY(
  SELECT l.anonymous_id FROM identity_links l WHERE l.project_id = ${s.projectId}::uuid AND l.distinct_id = ${id}::text
  UNION ALL
  SELECT ${id}::text WHERE NOT EXISTS (SELECT 1 FROM identity_links l WHERE l.project_id = ${s.projectId}::uuid AND l.anonymous_id = ${id}::text)))`;

/** Keyset pagination on (ts, id) descending: stable while new events arrive. */
export async function listEvents(run: Run, s: Scope, q: ListSpec): Promise<{ events: EventRow[]; nextCursor: string | null }> {
  const extra = [];
  if (q.name) extra.push(sql`e.name = ${q.name}::text`);
  if (q.distinctId) extra.push(personSql(s, q.distinctId));
  if (q.sessionId) extra.push(sql`e.session_id = ${q.sessionId}::text`);
  if (q.cursor) {
    const [ts, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
    if (!isIsoInstant(ts) || !id || !UUID.test(id)) throw new QueryError('Invalid cursor'); // ISO exactly as issued: Date.parse accepts '1', ::timestamptz does not
    extra.push(sql`(e.ts, e.id) < (${ts}::timestamptz, ${id}::uuid)`);
  }
  const rows = await run<Raw>(sql`
    SELECT ${COLS} FROM ${FROM_EVENTS} WHERE ${whereSql(s, q.filters, extra)}
    ORDER BY e.ts DESC, e.id DESC LIMIT ${q.limit + 1}::int`);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return { events: page.map(toRow), nextCursor: rows.length > q.limit && last ? Buffer.from(`${new Date(last.ts).toISOString()}|${last.id}`).toString('base64url') : null };
}

export async function eventNames(run: Run, s: Scope, f: Filters, search: string | undefined, limit: number) {
  const rows = await run<{ name: string; n: number }>(sql`
    SELECT e.name, count(*)::int AS n FROM ${FROM_EVENTS}
    WHERE ${whereSql(s, f, search ? [sql`strpos(lower(e.name), lower(${search}::text)) > 0`] : [])}
    GROUP BY e.name ORDER BY n DESC, e.name LIMIT ${limit}::int`);
  return rows.map((r) => ({ name: r.name, count: num(r.n) }));
}

const SAMPLE = 5000;

/** Property keys seen on the latest events (sampled: autocompletion does not need exact counts). */
export async function propertyKeys(run: Run, s: Scope, f: Filters, eventName?: string) {
  const rows = await run<{ key: string; type: string; n: number }>(sql`
    SELECT kv.key, mode() WITHIN GROUP (ORDER BY jsonb_typeof(kv.value)) AS type, count(*)::int AS n
    FROM (SELECT e.props FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, eventName ? [sql`e.name = ${eventName}::text`] : [])}
          ORDER BY e.ts DESC LIMIT ${SAMPLE}::int) x, LATERAL jsonb_each(x.props) kv
    GROUP BY kv.key ORDER BY n DESC, kv.key LIMIT 200`);
  return rows.map((r) => ({ key: r.key, type: r.type, count: num(r.n) }));
}

export async function propertyValues(run: Run, s: Scope, f: Filters, key: string, eventName?: string, limit = 20) {
  const rows = await run<{ value: string; n: number }>(sql`
    SELECT v AS value, count(*)::int AS n FROM (
      SELECT e.props ->> ${key}::text AS v FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, eventName ? [sql`e.name = ${eventName}::text`] : [])}
      ORDER BY e.ts DESC LIMIT ${SAMPLE}::int) x
    WHERE v IS NOT NULL GROUP BY v ORDER BY n DESC, v LIMIT ${limit}::int`);
  return rows.map((r) => ({ value: r.value, count: num(r.n) }));
}

/**
 * Cursor of the live feed: events are ordered by arrival (received_at, id), not by their client timestamp. received_at is
 * the inserting transaction's start, so a long transaction commits rows older than the cursor: every poll re-reads the
 * LIVE_OVERLAP_MS before it, minus the ids already sent (kept while they are inside that window).
 */
export interface LiveCursor { at: string; id: string; sent?: { id: string; at: string }[] }
export const LIVE_OVERLAP_MS = 15_000;
// shortcut: past LIVE_SENT_MAX events in 15 s the oldest ids are forgotten and may be sent twice; fine at live-feed volumes.
const LIVE_SENT_MAX = 5000;

/** Next cursor after `rows` (received_at as `at`, ascending): latest arrival seen, sent ids pruned to the overlap window. */
export function nextLiveCursor(prev: LiveCursor | null, rows: { id: string; at: string }[]): LiveCursor | null {
  const last = rows[rows.length - 1];
  if (!last) return prev;
  const top = prev && prev.at > last.at ? prev : { at: last.at, id: last.id };
  const keepFrom = Date.parse(top.at) - LIVE_OVERLAP_MS - 1000; // 1 s margin over the SQL window
  const sent = [...(prev?.sent ?? []), ...rows].filter((x) => Date.parse(x.at) >= keepFrom).slice(-LIVE_SENT_MAX);
  return { at: top.at, id: top.id, sent };
}

export async function liveEvents(run: Run, s: Scope, after: LiveCursor | null, limit: number, env?: string): Promise<{ events: EventRow[]; cursor: LiveCursor | null }> {
  const envSql = env ? sql`AND e.environment = ${env}::text` : sql``;
  const raw = after
    ? await run<Raw & { rc: string }>(sql`
        SELECT ${COLS}, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS rc
        FROM ${FROM_EVENTS} WHERE e.project_id = ${s.projectId}::uuid ${envSql}
          AND e.received_at > ${after.at}::timestamptz - ${LIVE_OVERLAP_MS}::int * interval '1 millisecond'
          AND e.id <> ALL(${(after.sent ?? []).map((x) => x.id)}::uuid[])
        ORDER BY e.received_at, e.id LIMIT ${limit}::int`)
    : (await run<Raw & { rc: string }>(sql`
        SELECT ${COLS}, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS rc
        FROM ${FROM_EVENTS} WHERE e.project_id = ${s.projectId}::uuid ${envSql}
        ORDER BY e.received_at DESC, e.id DESC LIMIT ${limit}::int`)).reverse();
  return { events: raw.map(toRow), cursor: nextLiveCursor(after, raw.map((r) => ({ id: r.id, at: r.rc }))) };
}

// ---------- frustration & heatmap inputs ----------

export interface SelectorFrustration { selector: string; rageClicks: number; deadClicks: number; errorClicks: number }
export interface FrustrationRow { path: string; rageClicks: number; deadClicks: number; errorClicks: number; sessions: number; selectors: SelectorFrustration[] }

const NAMES = sql`e.name IN ('$rageclick', '$deadclick', '$errorclick')`;
const PATH = pathSql(sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`);
const SELECTOR = sql`e.props ->> 'selector'`;

/** Rage / dead / error clicks per page, with the most frustrating elements (FR-RPW-14). Ranked in SQL: a busy site has far too many (page, selector) pairs to return them all. */
export async function frustration(run: Run, s: Scope, f: Filters, limit: number): Promise<FrustrationRow[]> {
  const count = (name: string) => sql`(count(*) FILTER (WHERE e.name = ${name}::text))::int`;
  const counts = sql`${count('$rageclick')} AS rage, ${count('$deadclick')} AS dead, ${count('$errorclick')} AS err`;
  const pages = await run<{ path: string; rage: number; dead: number; err: number; sess: number }>(sql`
    SELECT ${PATH} AS path, ${counts}, count(DISTINCT e.session_id)::int AS sess
    FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [NAMES])} GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT ${limit}::int`);
  if (!pages.length) return [];
  const sels = await run<{ path: string; selector: string; rage: number; dead: number; err: number }>(sql`
    SELECT path, selector, rage, dead, err FROM (
      SELECT ${PATH} AS path, ${SELECTOR} AS selector, ${counts}, row_number() OVER (PARTITION BY ${PATH} ORDER BY count(*) DESC, ${SELECTOR}) AS rn
      FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [NAMES, sql`${SELECTOR} IS NOT NULL`, sql`${PATH} = ANY(${pages.map((p) => p.path)}::text[])`])}
      GROUP BY 1, 2) x
    WHERE rn <= 5 ORDER BY rn`);
  return pages.map((p) => ({
    path: p.path, rageClicks: num(p.rage), deadClicks: num(p.dead), errorClicks: num(p.err), sessions: num(p.sess),
    selectors: sels.filter((x) => x.path === p.path).map((x) => ({ selector: x.selector, rageClicks: num(x.rage), deadClicks: num(x.dead), errorClicks: num(x.err) })),
  }));
}

export const HEATMAP_GRID = 500;
/** Widest viewport (CSS px) still counted as a phone: tablets and up read the desktop layout. */
export const MOBILE_MAX_WIDTH = 768;
export const HEATMAP_DEVICES = ['desktop', 'mobile'] as const;
export type HeatmapDevice = (typeof HEATMAP_DEVICES)[number];
export interface HeatmapRow { urlPattern: string; kind: 'click' | 'scroll'; device: HeatmapDevice; x: number; y: number; count: number }

/**
 * Device class of an event: a native mobile app, else the viewport width the SDK sent with it (the document width of a click
 * when an older SDK did not send one). An event with neither is a desktop one, like before the split.
 */
const deviceSql = () => sql`(CASE WHEN e.props ->> 'platform' IN ('android', 'ios') OR COALESCE(${numericProp('viewport_w')}, ${numericProp('doc_w')}) < ${MOBILE_MAX_WIDTH}::int THEN 'mobile' ELSE 'desktop' END)`;

/**
 * One local day of $autocapture clicks (document coordinates normalized to a 500x500 grid) and $scroll_depth (1 % bins), kept
 * apart per device: a phone and a desktop lay the same URL out differently, so their clicks do not share a grid.
 */
export async function heatmapDay(run: Run, s: Scope, day: string): Promise<HeatmapRow[]> {
  const win = sql`e.project_id = ${s.projectId}::uuid
    AND e.ts >= (${day}::date)::timestamp AT TIME ZONE ${s.tz}::text AND e.ts < ((${day}::date + 1)::timestamp AT TIME ZONE ${s.tz}::text)`;
  const url = pathSql(sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`);
  const rows = await run<{ url_pattern: string; kind: 'click' | 'scroll'; device: HeatmapDevice; x: number; y: number; n: number }>(sql`
    SELECT url AS url_pattern, 'click'::text AS kind, device, gx AS x, gy AS y, count(*)::int AS n FROM (
      SELECT ${url} AS url, ${deviceSql()} AS device,
             LEAST(GREATEST(floor(${numericProp('x')} / ${numericProp('doc_w')} * ${HEATMAP_GRID}::int), 0), ${HEATMAP_GRID - 1}::int)::int AS gx,
             LEAST(GREATEST(floor(${numericProp('y')} / ${numericProp('doc_h')} * ${HEATMAP_GRID}::int), 0), ${HEATMAP_GRID - 1}::int)::int AS gy
      FROM events e WHERE ${win} AND e.name = '$autocapture' AND ${numericProp('x')} IS NOT NULL AND ${numericProp('y')} IS NOT NULL AND ${numericProp('doc_w')} > 0 AND ${numericProp('doc_h')} > 0) c
    GROUP BY 1, 3, 4, 5
    UNION ALL
    SELECT ${url}, 'scroll', ${deviceSql()}, 0, LEAST(GREATEST(floor(${numericProp('max_pct')}), 0), 100)::int, count(*)::int
    FROM events e WHERE ${win} AND e.name = '$scroll_depth' AND ${numericProp('max_pct')} IS NOT NULL
      AND e.props ->> 'resumed' IS DISTINCT FROM 'true' -- the second report of a page view (the reader came back and read further) is not another view
    GROUP BY 1, 3, 5`);
  return rows.map((r) => ({ urlPattern: r.url_pattern, kind: r.kind, device: r.device, x: num(r.x), y: num(r.y), count: num(r.n) }));
}

export interface PageSession { sessionId: string; ts: string; path: string; href: string; until: string | null }

/**
 * Newest page views whose path matches `pathRegex`, in sessions that have replay chunks; `until` = next page / screen view of the
 * same session (null = last one), `href` = the recorded URL (base for the relative URLs of the replay). `device` keeps the page
 * views made on that kind of device (the layout the clicks of that device were recorded on).
 */
export async function pageSessions(run: Run, s: Scope, pathRegex: string, limit: number, device?: HeatmapDevice): Promise<PageSession[]> {
  const url = sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`;
  const path = pathSql(url);
  const rows = await run<{ session_id: string; ts: Date; path: string; href: string; until: Date | null }>(sql`
    SELECT v.session_id, v.ts, v.path, v.href,
      (SELECT min(n.ts) FROM events n WHERE n.project_id = ${s.projectId}::uuid AND n.session_id = v.session_id AND n.name IN ('$pageview', '$screen') AND n.ts > v.ts AND n.ts < v.ts + interval '1 day') AS until
    FROM (
      SELECT e.session_id, e.ts, ${path} AS path, ${url} AS href
      FROM events e WHERE e.project_id = ${s.projectId}::uuid AND e.name IN ('$pageview', '$screen') AND e.session_id IS NOT NULL
        AND e.ts > now() - interval '30 days' AND ${path} ~ ${pathRegex}::text${device ? sql` AND ${deviceSql()} = ${device}::text` : empty}
        AND EXISTS (SELECT 1 FROM replay_chunks c WHERE c.project_id = e.project_id AND c.session_id = e.session_id AND c.kind = 'dom')
      ORDER BY e.ts DESC LIMIT ${limit}::int) v
    ORDER BY v.ts DESC`);
  return rows.map((r) => ({ sessionId: r.session_id, ts: new Date(r.ts).toISOString(), path: r.path, href: r.href, until: r.until ? new Date(r.until).toISOString() : null }));
}
