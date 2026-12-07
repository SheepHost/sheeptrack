import { FROM_EVENTS, UID, num, preferHash, propFilterSql, sql, whereSql, type Filters, type PropFilter, type Run, type Scope } from './common.js';

export interface RetentionSpec {
  filters: Filters;
  startEvent: string;
  returnEvent: string;
  startProperties?: PropFilter[];
  period: 'day' | 'week';
  /** Number of periods after the cohort period (0..periods are returned). */
  periods: number;
}
export interface RetentionCohort { date: string; size: number; retained: (number | null)[]; rates: (number | null)[] }
export interface RetentionResult { period: 'day' | 'week'; periods: number; cohorts: RetentionCohort[]; averageRates: (number | null)[] }

const stepDays = (p: 'day' | 'week') => (p === 'week' ? 7 : 1);

/** Local calendar date of the start of the day/week of a timestamp expression. */
const localBucket = (p: 'day' | 'week', tz: string, col = sql`e.ts`) =>
  p === 'week' ? sql`date_trunc('week', ${col} AT TIME ZONE ${tz}::text)::date` : sql`(${col} AT TIME ZONE ${tz}::text)::date`;

/** Cohort = users whose first `startEvent` in the period falls in a day/week; retained = they did `returnEvent` k periods later. */
export async function retention(run: Run, s: Scope, q: RetentionSpec): Promise<RetentionResult> {
  const step = stepDays(q.period);
  const f = q.filters;
  const ext = new Date(Math.min(f.to.getTime() + (q.periods + 1) * step * 86400_000, Date.now() + 86400_000));
  const evFilters = { ...f, to: ext.getTime() > f.to.getTime() ? ext : f.to };
  const lo = localBucket(q.period, s.tz, sql`${f.from.toISOString()}::timestamptz`);
  const hi = localBucket(q.period, s.tz, sql`(${f.to.toISOString()}::timestamptz - interval '1 millisecond')`);
  // Two separate scans (no shared materialized CTE): thin hash aggregates stay in memory on month-long ranges.
  await preferHash(run);
  const rows = await run<{ cd: string; p: number; n: number }>(sql`
    WITH st AS (
      SELECT uid, min(d) AS cd FROM (
        SELECT ${UID} AS uid, ${localBucket(q.period, s.tz)} AS d
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, evFilters, [sql`e.name = ${q.startEvent}::text`, ...(q.startProperties ?? []).map(propFilterSql)])}) x
      WHERE d >= ${lo} AND d <= ${hi} GROUP BY uid
    ), rt AS (
      SELECT ${UID} AS uid, ${localBucket(q.period, s.tz)} AS d
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, evFilters, [sql`e.name = ${q.returnEvent}::text`])}
      GROUP BY 1, 2)
    SELECT cd::text AS cd, ((rt.d - st.cd) / ${step}::int)::int AS p, count(*)::int AS n
    FROM st JOIN rt ON rt.uid = st.uid AND rt.d >= st.cd WHERE (rt.d - st.cd) / ${step}::int <= ${q.periods}::int GROUP BY 1, 2
    UNION ALL SELECT cd::text, -1, count(*)::int FROM st GROUP BY cd`);
  const [{ today }] = await run<{ today: string }>(sql`SELECT ${localBucket(q.period, s.tz, sql`now()`)}::text AS today`);
  const by = new Map<string, RetentionCohort>();
  for (const r of rows) {
    const c = by.get(r.cd) ?? { date: r.cd, size: 0, retained: new Array(q.periods + 1).fill(0), rates: [] };
    if (num(r.p) === -1) c.size = num(r.n); else c.retained[num(r.p)] = num(r.n);
    by.set(r.cd, c);
  }
  const cohorts = [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const c of cohorts) {
    // Periods that are not over yet are unknown, not zero: `today` is the start of the running day/week, so period p
    // [date + p*step, date + (p+1)*step) is complete only when its end is not after it (a partial count is no rate).
    c.retained = c.retained.map((n, p) => (Date.parse(c.date) + (p + 1) * step * 86400_000 > Date.parse(today) ? null : n));
    c.rates = c.retained.map((n) => (n === null || !c.size ? null : n / c.size));
  }
  // Weighted by cohort size (retained users over starting users), not a mean of the rates: a 1-user cohort at 100 % must not weigh like a 1000-user one.
  const averageRates = Array.from({ length: q.periods + 1 }, (_, p) => {
    const xs = cohorts.filter((c) => c.retained[p] !== null && c.size > 0);
    const size = xs.reduce((a, c) => a + c.size, 0);
    return size ? xs.reduce((a, c) => a + (c.retained[p] as number), 0) / size : null;
  });
  return { period: q.period, periods: q.periods, cohorts, averageRates };
}
