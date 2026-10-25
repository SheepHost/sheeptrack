import { FROM_EVENTS, UID, num, sql, whereSql, type Filters, type Run, type Scope } from './common.js';

const bucketDate = (unit: 'day' | 'week', tz: string) =>
  unit === 'week' ? sql`date_trunc('week', e.ts AT TIME ZONE ${tz}::text)::date` : sql`(e.ts AT TIME ZONE ${tz}::text)::date`;
const edge = (unit: 'day' | 'week', tz: string, ts: Date, minusMs = 0) => {
  const t = sql`(${ts.toISOString()}::timestamptz - ${minusMs}::int * interval '1 millisecond') AT TIME ZONE ${tz}::text`;
  return unit === 'week' ? sql`date_trunc('week', ${t})::date` : sql`(${t})::date`;
};

export interface LifecycleSpec { filters: Filters; interval: 'day' | 'week'; /** Activity = this event (default: any event). */ event?: string }
export interface LifecycleResult {
  interval: 'day' | 'week';
  buckets: string[];
  /** First activity ever (within the project data). */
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
  const rows = await run<{ d: string; status: string; n: number }>(sql`
    WITH act AS (
      SELECT ${UID} AS uid, ${bucketDate(q.interval, s.tz)} AS d
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, { ...f, from: new Date(f.from.getTime() - step * 86400_000) }, name)}
      GROUP BY 1, 2
    ), bounds AS (SELECT ${edge(q.interval, s.tz, f.from)} AS lo, ${edge(q.interval, s.tz, f.to, 1)} AS hi),
    first AS (
      SELECT ${UID} AS uid, min(${bucketDate(q.interval, s.tz)}) AS fd
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, { ...f, from: new Date(0) }, name)} AND ${UID} IN (SELECT uid FROM act)
      GROUP BY 1
    ), cur AS (SELECT a.uid, a.d, fi.fd FROM act a JOIN first fi ON fi.uid = a.uid, bounds b WHERE a.d >= b.lo)
    SELECT d::text, 'new' AS status, count(*)::int AS n FROM cur WHERE fd = d GROUP BY d
    UNION ALL SELECT c.d::text, 'returning', count(*)::int FROM cur c WHERE c.fd < c.d AND EXISTS (SELECT 1 FROM act p WHERE p.uid = c.uid AND p.d = c.d - ${step}::int) GROUP BY c.d
    UNION ALL SELECT c.d::text, 'resurrecting', count(*)::int FROM cur c WHERE c.fd < c.d AND NOT EXISTS (SELECT 1 FROM act p WHERE p.uid = c.uid AND p.d = c.d - ${step}::int) GROUP BY c.d
    UNION ALL SELECT (a.d + ${step}::int)::text, 'dormant', count(*)::int FROM act a, bounds b
      WHERE a.d + ${step}::int BETWEEN b.lo AND b.hi AND NOT EXISTS (SELECT 1 FROM act n WHERE n.uid = a.uid AND n.d = a.d + ${step}::int) GROUP BY a.d`);
  const labels = await run<{ d: string }>(sql`
    SELECT g::date::text AS d FROM generate_series(${edge(q.interval, s.tz, f.from)}, ${edge(q.interval, s.tz, f.to, 1)}, ${step}::int * interval '1 day') g`);
  const buckets = labels.map((l) => l.d);
  const pick = (status: string) => buckets.map((b) => num(rows.find((r) => r.status === status && r.d === b)?.n));
  return { interval: q.interval, buckets, new: pick('new'), returning: pick('returning'), resurrecting: pick('resurrecting'), dormant: pick('dormant') };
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
  const [{ len }] = await run<{ len: number }>(sql`
    SELECT count(*)::int AS len FROM generate_series(${edge(q.interval, s.tz, f.from)}, ${edge(q.interval, s.tz, f.to, 1)}, ${step}::int * interval '1 day')`);
  const rows = await run<{ active: number; users: number }>(sql`
    SELECT active, count(*)::int AS users FROM (
      SELECT uid, count(*)::int AS active FROM (
        SELECT ${UID} AS uid, ${bucketDate(q.interval, s.tz)} AS d
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, f, q.event ? [sql`e.name = ${q.event}::text`] : [])}
        GROUP BY 1, 2) days GROUP BY uid) x GROUP BY active`);
  const totalUsers = rows.reduce((a, r) => a + num(r.users), 0);
  const buckets = Array.from({ length: len }, (_, i) => {
    const users = num(rows.find((r) => num(r.active) === i + 1)?.users);
    return { active: i + 1, users, share: totalUsers ? users / totalUsers : 0 };
  });
  return { interval: q.interval, periodLength: len, totalUsers, buckets };
}
