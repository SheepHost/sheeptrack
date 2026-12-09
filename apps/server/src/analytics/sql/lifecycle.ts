import { FROM_EVENTS, MASK_BITS, UID, empty, join, num, preferHash, raw, sql, whereSql, type Filters, type Run, type Scope, type Sql } from './common.js';

const bucketDate = (unit: 'day' | 'week', tz: string) =>
  unit === 'week' ? sql`date_trunc('week', e.ts AT TIME ZONE ${tz}::text)::date` : sql`(e.ts AT TIME ZONE ${tz}::text)::date`;
const edge = (unit: 'day' | 'week', tz: string, ts: Date, minusMs = 0) => {
  const t = sql`(${ts.toISOString()}::timestamptz - ${minusMs}::int * interval '1 millisecond') AT TIME ZONE ${tz}::text`;
  return unit === 'week' ? sql`date_trunc('week', ${t})::date` : sql`(${t})::date`;
};
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400_000;
/**
 * How far before the period "seen before" looks (persons.first_seen would ignore the event / environment filters).
 * shortcut: a user idle for longer than this counts as new again; upgrade to a per-filter first-seen table if that matters.
 */
export const HISTORY_DAYS = 365;
const historyStart = (cutoff: Date) => new Date(cutoff.getTime() - HISTORY_DAYS * 86400_000);

/**
 * Per unified user, one bit mask of the buckets (days / weeks) it was active in, computed per raw id first (a plain column, so the workers
 * aggregate in parallel) and combined per unified id after. `extra` aggregates are combined with the given function. See MASK_BITS.
 */
function userMasks(s: Scope, f: Filters, where: Sql[], idx: Sql, maskFilter: Sql, extra: { name: string; inner: Sql; outer: string }[] = []): Sql {
  const w = whereSql(s, f, where);
  const ex = extra.map((x) => sql`, ${x.inner} AS ${raw(x.name)}`);
  if (f.cohortIds?.length || f.excludeCohortIds?.length) {
    return sql`SELECT ${UID} AS uid, bit_or(1::bigint << ${idx}) FILTER (WHERE ${maskFilter}) AS m ${ex.length ? join(ex, ' ') : empty} FROM ${FROM_EVENTS} WHERE ${w} GROUP BY 1`;
  }
  return sql`SELECT COALESCE(il.distinct_id, g.did) AS uid, bit_or(g.m) AS m ${extra.length ? join(extra.map((x) => sql`, ${raw(x.outer)}(g.${raw(x.name)}) AS ${raw(x.name)}`), ' ') : empty}
    FROM (SELECT e.distinct_id AS did, bit_or(1::bigint << ${idx}) FILTER (WHERE ${maskFilter}) AS m ${ex.length ? join(ex, ' ') : empty} FROM events e WHERE ${w} GROUP BY 1) g
    LEFT JOIN identity_links il ON il.project_id = ${s.projectId}::uuid AND il.anonymous_id = g.did GROUP BY 1`;
}

export interface LifecycleSpec { filters: Filters; interval: 'day' | 'week'; /** Activity = this event (default: any event). */ event?: string }
export interface LifecycleResult {
  interval: 'day' | 'week';
  buckets: string[];
  /** First activity in the HISTORY_DAYS before the period. */
  new: number[];
  /** Active now and in the previous bucket. */
  returning: number[];
  /** Active now, not in the previous bucket, but seen before. */
  resurrecting: number[];
  /** Active in the previous bucket, not now (positive counts). */
  dormant: number[];
}

/** New / returning / resurrecting / dormant users per day or week (FR-ADV-06). */
export async function lifecycle(run: Run, s: Scope, q: LifecycleSpec): Promise<LifecycleResult> {
  const step = q.interval === 'week' ? 7 : 1;
  const f = q.filters;
  const name = q.event ? [sql`e.name = ${q.event}::text`] : [];
  await preferHash(run);
  const labels = await run<{ d: string }>(sql`
    SELECT g::date::text AS d FROM generate_series(${edge(q.interval, s.tz, f.from)}, ${edge(q.interval, s.tz, f.to, 1)}, ${step}::int * interval '1 day') g`);
  const buckets = labels.map((l) => l.d);
  // The lookback starts at the beginning of the bucket before the first one, not at `from` minus one step: when the period starts
  // mid-bucket, the previous bucket would otherwise be cut short and users active only in its first part would read as resurrecting
  // instead of returning (and be missing from dormant).
  const [{ d0, c0 }] = await run<{ d0: string; c0: Date | string }>(sql`
    SELECT (${edge(q.interval, s.tz, f.from)} - ${step}::int)::text AS d0,
      ((${edge(q.interval, s.tz, f.from)} - ${step}::int)::timestamp AT TIME ZONE ${s.tz}::text) AS c0`);
  const cutoff = new Date(c0);
  // Bucket 0 is the one holding the start of the lookback window; the period's buckets follow.
  const bit = (d: string) => (dayNumber(d) - dayNumber(d0)) / step;
  const last = buckets.length ? bit(buckets[buckets.length - 1]) : -1;

  const rows: { d: string; status: string; n: number }[] = [];
  if (last >= 0 && last < MASK_BITS) {
    // Each user is reduced to the mask of its active buckets since the lookback start and the date of its very first event: every status
    // of every bucket is then a test on two bits (this bucket, the one before), counted in one pass over the users.
    const idx = sql`((${bucketDate(q.interval, s.tz)} - ${d0}::date) / ${step}::int)`;
    const tests = buckets.map((d, j) => {
      const b = 1n << BigInt(bit(d)), p = bit(d) > 0 ? 1n << BigInt(bit(d) - 1) : 0n;
      const here = sql`(m & ${b}::bigint <> 0)`, before = sql`(m & ${p}::bigint <> 0)`;
      return sql`(count(*) FILTER (WHERE ${here} AND fd = ${d}::date))::int AS ${raw(`n${j}`)},
        (count(*) FILTER (WHERE ${here} AND ${before}))::int AS ${raw(`r${j}`)},
        (count(*) FILTER (WHERE ${here} AND NOT ${before} AND fd < ${d}::date))::int AS ${raw(`s${j}`)},
        (count(*) FILTER (WHERE ${before} AND NOT ${here}))::int AS ${raw(`z${j}`)}`;
    });
    const firstDay = q.interval === 'week' ? sql`date_trunc('week', t0 AT TIME ZONE ${s.tz}::text)::date` : sql`(t0 AT TIME ZONE ${s.tz}::text)::date`;
    const [r] = await run<Record<string, number>>(sql`
      SELECT ${join(tests, ', ')} FROM (
        SELECT m, ${firstDay} AS fd FROM (${userMasks(s, { ...f, from: historyStart(cutoff) }, name, idx, sql`e.ts >= ${cutoff.toISOString()}::timestamptz`,
          [{ name: 't0', inner: sql`min(e.ts)`, outer: 'min' }])}) u WHERE m IS NOT NULL AND m <> 0) x`);
    buckets.forEach((d, j) => {
      for (const [status, key] of [['new', 'n'], ['returning', 'r'], ['resurrecting', 's'], ['dormant', 'z']] as const) rows.push({ d, status, n: num(r[`${key}${j}`]) });
    });
  } else {
    rows.push(...await lifecycleByWindows(run, s, q, name, cutoff, step));
  }
  const pick = (status: string) => buckets.map((b) => num(rows.find((r) => r.status === status && r.d === b)?.n));
  return { interval: q.interval, buckets, new: pick('new'), returning: pick('returning'), resurrecting: pick('resurrecting'), dormant: pick('dormant') };
}

/** Periods too long for a bit mask: every (user, active bucket) pair, with lag / lead windows. */
async function lifecycleByWindows(run: Run, s: Scope, q: LifecycleSpec, name: Sql[], cutoff: Date, step: number): Promise<{ d: string; status: string; n: number }[]> {
  const f = q.filters;
  // One pass over the history gives every (user, active day) with the time of its latest event; the users active in the lookback window
  // and each one's first day ever both come from it, instead of scanning the events a second time.
  return run<{ d: string; status: string; n: number }>(sql`
    WITH ud AS MATERIALIZED (
      SELECT uid, d, max(ts) AS last_ts FROM (
        SELECT ${UID} AS uid, ${bucketDate(q.interval, s.tz)} AS d, e.ts
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, { ...f, from: historyStart(cutoff) }, name)}) x
      GROUP BY uid, d
    ), bounds AS (SELECT ${edge(q.interval, s.tz, f.from)} AS lo, ${edge(q.interval, s.tz, f.to, 1)} AS hi),
    -- first day ever of the users active in the lookback window
    first AS (SELECT uid, min(d) AS fd FROM ud GROUP BY uid HAVING max(last_ts) >= ${cutoff.toISOString()}::timestamptz),
    -- previous / next active day of the same user: returning = active the bucket before, resurrecting = not; dormant = active, but not the bucket after.
    -- "C" collation: the user id is only grouped, and binary comparison sorts a million ids several times faster.
    w AS MATERIALIZED (
      SELECT a.uid, a.d, fi.fd, lag(a.d) OVER u AS pd, lead(a.d) OVER u AS nd
      FROM (SELECT uid, d FROM ud WHERE last_ts >= ${cutoff.toISOString()}::timestamptz) a JOIN first fi ON fi.uid = a.uid
      WINDOW u AS (PARTITION BY a.uid COLLATE "C" ORDER BY a.d))
    SELECT w.d::text, CASE WHEN w.fd = w.d THEN 'new' WHEN w.pd = w.d - ${step}::int THEN 'returning' ELSE 'resurrecting' END AS status, count(*)::int AS n
    FROM w, bounds b WHERE w.d >= b.lo GROUP BY 1, 2
    UNION ALL SELECT (w.d + ${step}::int)::text, 'dormant', count(*)::int FROM w, bounds b
      WHERE w.d + ${step}::int BETWEEN b.lo AND b.hi AND (w.nd IS NULL OR w.nd <> w.d + ${step}::int) GROUP BY w.d`);
}

export interface StickinessSpec { filters: Filters; interval: 'day' | 'week'; event?: string }
export interface StickinessResult {
  interval: 'day' | 'week';
  /** Number of days (or weeks) in the period. */
  periodLength: number;
  totalUsers: number;
  /** buckets[i]: users active on exactly i+1 days (weeks). */
  buckets: { active: number; users: number; share: number }[];
}

/** How many days (weeks) in the period each user was active (FR-ADV-07). */
export async function stickiness(run: Run, s: Scope, q: StickinessSpec): Promise<StickinessResult> {
  const f = q.filters;
  const step = q.interval === 'week' ? 7 : 1;
  const name = q.event ? [sql`e.name = ${q.event}::text`] : [];
  await preferHash(run);
  const [{ len, lo }] = await run<{ len: number; lo: string }>(sql`
    SELECT count(*)::int AS len, min(g)::date::text AS lo FROM generate_series(${edge(q.interval, s.tz, f.from)}, ${edge(q.interval, s.tz, f.to, 1)}, ${step}::int * interval '1 day') g`);
  // Few buckets: a user's active buckets are one mask, and the number of active buckets is its bit count.
  const rows = len > 0 && len <= MASK_BITS
    ? await run<{ active: number; users: number }>(sql`
        SELECT active, count(*)::int AS users FROM (
          SELECT bit_count(m::bit(64)) AS active FROM (${userMasks(s, f, name, sql`((${bucketDate(q.interval, s.tz)} - ${lo}::date) / ${step}::int)`, sql`true`)}) u) x GROUP BY active`)
    : await run<{ active: number; users: number }>(sql`
        SELECT active, count(*)::int AS users FROM (
          SELECT uid, count(*)::int AS active FROM (
            SELECT ${UID} AS uid, ${bucketDate(q.interval, s.tz)} AS d
            FROM ${FROM_EVENTS}
            WHERE ${whereSql(s, f, name)}
            GROUP BY 1, 2) days GROUP BY uid) x GROUP BY active`);
  const totalUsers = rows.reduce((a, r) => a + num(r.users), 0);
  const buckets = Array.from({ length: len }, (_, i) => {
    const users = num(rows.find((r) => num(r.active) === i + 1)?.users);
    return { active: i + 1, users, share: totalUsers ? users / totalUsers : 0 };
  });
  return { interval: q.interval, periodLength: len, totalUsers, buckets };
}
