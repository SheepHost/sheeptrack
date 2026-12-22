import { BUCKET_FMT, FROM_EVENTS, MASK_BITS, UID, bucketIndexSql, bucketSql, numericProp, preferHash, previousPeriod, propFilterSql, raw, join, sql, unitSql, whereSql, QueryError, type Filters, type Fork, type PropFilter, type Run, type Scope, type Unit } from './common.js';

export const MATHS = ['total', 'unique', 'sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'] as const;
export type MathKind = (typeof MATHS)[number];
export interface SeriesSpec { id: string; event: string; math?: MathKind; property?: string; properties?: PropFilter[]; label?: string }
export interface TrendsSpec {
  filters: Filters;
  interval: Unit;
  series: SeriesSpec[];
  breakdown?: { property: string; limit?: number };
  compare?: boolean;
  /** Arithmetic between series ids, e.g. "A/B", "A+B", "A-B", "(A-B)/A". */
  formula?: string;
}
export interface SeriesResult { id: string; label: string; breakdown?: string; data: (number | null)[]; total: number | null }
export interface TrendsResult {
  interval: Unit;
  buckets: string[];
  series: SeriesResult[];
  formula?: SeriesResult;
  previous?: { buckets: string[]; series: SeriesResult[]; formula?: SeriesResult };
}

const NEEDS_PROP: MathKind[] = ['sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'];

function aggSql(math: MathKind): ReturnType<typeof sql> {
  switch (math) {
    case 'total': return sql`count(*)`;
    case 'unique': return sql`count(DISTINCT uid)`;
    case 'sum': return sql`sum(val)`;
    case 'avg': return sql`avg(val)`;
    case 'min': return sql`min(val)`;
    case 'max': return sql`max(val)`;
    case 'p50': return sql`percentile_cont(0.5) WITHIN GROUP (ORDER BY val)`;
    case 'p90': return sql`percentile_cont(0.9) WITHIN GROUP (ORDER BY val)`;
    case 'p99': return sql`percentile_cont(0.99) WITHIN GROUP (ORDER BY val)`;
  }
}

/** All bucket labels of the period, zero-filled by the caller. */
export async function bucketLabels(run: Run, s: Scope, f: Filters, unit: Unit): Promise<string[]> {
  const rows = await run<{ b: string }>(sql`
    SELECT to_char(g, ${BUCKET_FMT}) AS b
    FROM generate_series(
      date_trunc(${unitSql(unit)}, ${f.from.toISOString()}::timestamptz AT TIME ZONE ${s.tz}::text),
      date_trunc(${unitSql(unit)}, (${f.to.toISOString()}::timestamptz - interval '1 millisecond') AT TIME ZONE ${s.tz}::text),
      ('1 ' || ${unit}::text)::interval) g`);
  return rows.map((r) => r.b);
}

async function oneSeries(run: Run, s: Scope, f: Filters, unit: Unit, sp: SeriesSpec, bd: TrendsSpec['breakdown'], labels: string[]): Promise<SeriesResult[]> {
  const math = sp.math ?? 'total';
  const needVal = NEEDS_PROP.includes(math);
  if (needVal && !sp.property) throw new QueryError(`Series ${sp.id}: "${math}" needs a property`);
  const limit = Math.min(bd?.limit ?? 10, 50);
  await preferHash(run);
  const scan = sql`
      SELECT ${bucketSql(unit, s.tz)} AS b, ${UID} AS uid,
             ${needVal ? numericProp(sp.property!) : sql`NULL::numeric`} AS val,
             ${bd ? sql`COALESCE(e.props ->> ${bd.property}::text, '(none)')` : sql`''::text`} AS bd
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, f, [sql`e.name = ${sp.event}::text`, ...(sp.properties ?? []).map(propFilterSql)])}
        ${needVal ? sql`AND jsonb_typeof(e.props -> ${sp.property!}::text) = 'number'` : sql``}`;
  const cohortFilter = !!(f.cohortIds?.length || f.excludeCohortIds?.length);
  const bdExpr = bd ? sql`COALESCE(e.props ->> ${bd.property}::text, '(none)')` : sql`''::text`;
  const where = whereSql(s, f, [sql`e.name = ${sp.event}::text`, ...(sp.properties ?? []).map(propFilterSql)]);
  // Unique users over few buckets: one bit mask per (value, user) instead of a hash of every (bucket, value, user) triple.
  const masks = () => cohortFilter
    ? sql`SELECT ${bdExpr} AS bd, ${UID} AS uid, bit_or(1::bigint << ${bucketIndexSql(unit, s.tz, labels[0])}) AS mask, count(*) AS c FROM ${FROM_EVENTS} WHERE ${where} GROUP BY 1, 2`
    : sql`SELECT g.bd, COALESCE(il.distinct_id, g.did) AS uid, bit_or(g.mask) AS mask, sum(g.c) AS c
          FROM (SELECT ${bdExpr} AS bd, e.distinct_id AS did, bit_or(1::bigint << ${bucketIndexSql(unit, s.tz, labels[0])}) AS mask, count(*) AS c FROM events e WHERE ${where} GROUP BY 1, 2) g
          LEFT JOIN identity_links il ON il.project_id = ${s.projectId}::uuid AND il.anonymous_id = g.did GROUP BY 1, 2`;
  const kept = bd
    ? sql`, top AS (SELECT bd FROM m GROUP BY bd ORDER BY sum(c) DESC, bd LIMIT ${limit}::int), kept AS (SELECT m.* FROM m WHERE m.bd IN (SELECT bd FROM top))`
    : sql`, kept AS (SELECT * FROM m)`;
  const maskPath = math === 'unique' && labels.length > 0 && labels.length <= MASK_BITS;
  type R = { b: string | null; bd: string | null; v: string | null };
  // Breakdown: the `limit` values with the most events (ties by value) are kept; their event count is the (bd) grouping set / sum of c.
  const rows: R[] = maskPath
    ? (await run<Record<string, string>>(sql`
        WITH m AS MATERIALIZED (${masks()}) ${kept}
        SELECT bd, count(*)::text AS tot, ${join(labels.map((_, i) => sql`(count(*) FILTER (WHERE mask & ${1n << BigInt(i)}::bigint <> 0))::text AS ${raw(`c${i}`)}`), ', ')}
        FROM kept GROUP BY bd`))
      .flatMap((r) => [{ b: null, bd: r.bd, v: r.tot }, ...labels.map((l, i) => ({ b: l, bd: r.bd, v: r[`c${i}`] }))])
    : await run<R>(math === 'unique'
    // Distinct users: one hash pass collapses events to (bucket, value, user, events); the per-bucket and whole-period counts both read that small set.
    ? sql`
      WITH g AS MATERIALIZED (SELECT b, bd, uid, count(*) AS c FROM (${scan}) ev GROUP BY 1, 2, 3)
      ${bd ? sql`, top AS (SELECT bd FROM g GROUP BY bd ORDER BY sum(c) DESC, bd LIMIT ${limit}::int), kept AS (SELECT g.* FROM g WHERE g.bd IN (SELECT bd FROM top))` : sql`, kept AS (SELECT * FROM g)`}
      SELECT to_char(b, ${BUCKET_FMT}) AS b, bd, count(*)::text AS v FROM kept GROUP BY b, bd
      UNION ALL SELECT NULL, bd, count(*)::text FROM (SELECT bd, uid FROM kept GROUP BY 1, 2) y GROUP BY bd`
    : sql`
      WITH r AS (
        SELECT b, bd, ${aggSql(math)}::text AS v, count(*) AS cnt, grouping(b) AS tot FROM (${scan}) ev GROUP BY GROUPING SETS ((b, bd), (bd)))
      ${bd ? sql`, top AS (SELECT bd FROM r WHERE tot = 1 ORDER BY cnt DESC, bd LIMIT ${limit}::int)` : sql``}
      SELECT to_char(b, ${BUCKET_FMT}) AS b, bd, v FROM r ${bd ? sql`WHERE bd IN (SELECT bd FROM top)` : sql``}`);
  const byBd = new Map<string, Map<string | null, number>>();
  for (const r of rows) {
    const m = byBd.get(r.bd ?? '') ?? new Map();
    m.set(r.b, Number(r.v));
    byBd.set(r.bd ?? '', m);
  }
  if (!bd && !byBd.size) byBd.set('', new Map());
  const label = sp.label ?? `${sp.event}${math === 'total' ? '' : ` (${math}${sp.property ? ` ${sp.property}` : ''})`}`;
  const additive = math === 'total' || math === 'sum';
  return [...byBd.entries()].sort((a, b) => (b[1].get(null) ?? 0) - (a[1].get(null) ?? 0) || a[0].localeCompare(b[0])).map(([k, m]) => ({
    id: sp.id, label, ...(bd ? { breakdown: k } : {}),
    data: labels.map((l) => m.get(l) ?? (additive || math === 'unique' ? 0 : null)),
    total: m.get(null) ?? (additive || math === 'unique' ? 0 : null),
  }));
}

/** Evaluates "A/B", "A+B", "A-B", "A*B" and parentheses; null when a term is null or divides by zero. */
export function evalFormula(expr: string, vars: Record<string, number | null>): number | null {
  const toks = expr.match(/[A-Z]|\d+(?:\.\d+)?|[()+\-*/]/g);
  if (!toks || toks.join('') !== expr.replace(/\s+/g, '')) throw new QueryError(`Invalid formula "${expr}"`);
  let i = 0;
  const bad = (why: string): never => { throw new QueryError(`Invalid formula "${expr}": ${why}`); };
  const factor = (): number | null => {
    const t = toks[i++];
    if (t === undefined) return bad('it ends where a value is expected');
    if (t === '(') { const v = add(); if (toks[i++] !== ')') return bad('missing closing parenthesis'); return v; }
    if (t === '-') { const v = factor(); return v === null ? null : -v; }
    if (/^[A-Z]$/.test(t)) { if (!(t in vars)) throw new QueryError(`Unknown series ${t} in formula`); return vars[t]; }
    if (/^\d/.test(t)) return Number(t);
    return bad(`unexpected "${t}"`);
  };
  const mul = (): number | null => {
    let v = factor();
    while (toks[i] === '*' || toks[i] === '/') {
      const op = toks[i++]; const r = factor();
      v = v === null || r === null ? null : op === '*' ? v * r : r === 0 ? null : v / r;
    }
    return v;
  };
  const add = (): number | null => {
    let v = mul();
    while (toks[i] === '+' || toks[i] === '-') {
      const op = toks[i++]; const r = mul();
      v = v === null || r === null ? null : op === '+' ? v + r : v - r;
    }
    return v;
  };
  const out = add();
  if (i !== toks.length) throw new QueryError(`Invalid formula "${expr}"`);
  return out;
}

function formulaSeries(expr: string, series: SeriesResult[], n: number): SeriesResult {
  const at = (get: (s: SeriesResult) => number | null) => evalFormula(expr, Object.fromEntries(series.map((s) => [s.id, get(s)])));
  return { id: 'F', label: expr, data: Array.from({ length: n }, (_, i) => at((s) => s.data[i])), total: at((s) => s.total) };
}


async function period(fork: Fork, s: Scope, q: TrendsSpec, f: Filters) {
  const [buckets, ...parts] = await Promise.all([
    fork((run) => bucketLabels(run, s, f, q.interval)),
    ...q.series.map((sp) => fork(async (run) => oneSeries(run, s, f, q.interval, sp, q.breakdown, await bucketLabels(run, s, f, q.interval)))),
  ]);
  const series = (parts as SeriesResult[][]).flat();
  const formula = q.formula && !q.breakdown ? formulaSeries(q.formula, series, (buckets as string[]).length) : undefined;
  return { buckets: buckets as string[], series, formula };
}

/** Values one period of a trend may return (buckets x series x breakdown groups): beyond it the answer is tens of megabytes. */
export const MAX_TREND_POINTS = 500_000;
const UNIT_MS: Record<Unit, number> = { hour: 3600_000, day: 86400_000, week: 7 * 86400_000 };

/** Upper bound of the values one period returns, from the request alone (before any SQL): one bucket more for a period cut mid-bucket. */
export function trendPoints(q: Pick<TrendsSpec, 'filters' | 'interval' | 'series' | 'breakdown' | 'formula'>): number {
  const buckets = Math.floor((q.filters.to.getTime() - q.filters.from.getTime()) / UNIT_MS[q.interval]) + 2;
  // A formula adds one more series, only without a breakdown (see period()).
  const formula = q.formula && !q.breakdown ? 1 : 0;
  return buckets * (q.series.length * (q.breakdown ? Math.min(q.breakdown.limit ?? 10, 50) : 1) + formula);
}

export async function trends(fork: Fork, s: Scope, q: TrendsSpec): Promise<TrendsResult> {
  if (trendPoints(q) > MAX_TREND_POINTS) {
    throw new QueryError(`Too many values for one chart (${trendPoints(q)}, at most ${MAX_TREND_POINTS}): use a longer interval, a shorter period, fewer series or fewer breakdown values`);
  }
  const [cur, previous] = await Promise.all([
    period(fork, s, q, q.filters),
    q.compare ? period(fork, s, q, previousPeriod(q.filters, s.tz)) : undefined,
  ]);
  return { interval: q.interval, ...cur, ...(previous ? { previous } : {}) };
}
