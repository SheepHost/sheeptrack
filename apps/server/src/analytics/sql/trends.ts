import { BUCKET_FMT, FROM_EVENTS, UID, bucketSql, numericProp, previousPeriod, propFilterSql, sql, unitSql, whereSql, type Filters, type PropFilter, type Run, type Scope, type Unit } from './common.js';

export type MathKind = 'total' | 'unique' | 'sum' | 'avg' | 'min' | 'max' | 'p50' | 'p90' | 'p99';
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
async function bucketLabels(run: Run, s: Scope, f: Filters, unit: Unit): Promise<string[]> {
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
  if (needVal && !sp.property) throw new Error(`Series ${sp.id}: "${math}" needs a property`);
  const limit = Math.min(bd?.limit ?? 10, 50);
  const rows = await run<{ b: string | null; bd: string | null; v: string | null }>(sql`
    WITH ev AS (
      SELECT ${bucketSql(unit, s.tz)} AS b, ${UID} AS uid,
             ${needVal ? numericProp(sp.property!) : sql`NULL::numeric`} AS val,
             ${bd ? sql`COALESCE(e.props ->> ${bd.property}::text, '(none)')` : sql`''::text`} AS bd
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, f, [sql`e.name = ${sp.event}::text`, ...(sp.properties ?? []).map(propFilterSql)])}
        ${needVal ? sql`AND jsonb_typeof(e.props -> ${sp.property!}::text) = 'number'` : sql``}
    ), top AS (
      SELECT bd FROM ev GROUP BY bd ORDER BY count(*) DESC, bd LIMIT ${limit}::int
    ), kept AS MATERIALIZED (SELECT * FROM ev WHERE bd IN (SELECT bd FROM top))
    ${math === 'unique'
      // count(DISTINCT) over GROUPING SETS sorts every group; two hash passes over (bucket, user) pairs are much cheaper.
      ? sql`SELECT to_char(b, ${BUCKET_FMT}) AS b, bd, count(*)::text AS v FROM (SELECT b, bd, uid FROM kept GROUP BY 1, 2, 3) x GROUP BY b, bd
            UNION ALL SELECT NULL, bd, count(*)::text FROM (SELECT bd, uid FROM kept GROUP BY 1, 2) y GROUP BY bd`
      : sql`SELECT to_char(b, ${BUCKET_FMT}) AS b, bd, ${aggSql(math)}::text AS v FROM kept GROUP BY GROUPING SETS ((b, bd), (bd))`}`);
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
  if (!toks || toks.join('') !== expr.replace(/\s+/g, '')) throw new Error(`Invalid formula "${expr}"`);
  let i = 0;
  const factor = (): number | null => {
    const t = toks[i++];
    if (t === '(') { const v = add(); i++; return v; }
    if (t === '-') { const v = factor(); return v === null ? null : -v; }
    if (/^[A-Z]$/.test(t)) { if (!(t in vars)) throw new Error(`Unknown series ${t} in formula`); return vars[t]; }
    return Number(t);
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
  if (i !== toks.length) throw new Error(`Invalid formula "${expr}"`);
  return out;
}

function formulaSeries(expr: string, series: SeriesResult[], n: number): SeriesResult {
  const at = (get: (s: SeriesResult) => number | null) => evalFormula(expr, Object.fromEntries(series.map((s) => [s.id, get(s)])));
  return { id: 'F', label: expr, data: Array.from({ length: n }, (_, i) => at((s) => s.data[i])), total: at((s) => s.total) };
}

/** Each series (and each period) runs in its own transaction, concurrently: month-sized scans are CPU bound. */
export type Fork = <T>(fn: (run: Run) => Promise<T>) => Promise<T>;

async function period(fork: Fork, s: Scope, q: TrendsSpec, f: Filters) {
  const [buckets, ...parts] = await Promise.all([
    fork((run) => bucketLabels(run, s, f, q.interval)),
    ...q.series.map((sp) => fork(async (run) => oneSeries(run, s, f, q.interval, sp, q.breakdown, await bucketLabels(run, s, f, q.interval)))),
  ]);
  const series = (parts as SeriesResult[][]).flat();
  const formula = q.formula && !q.breakdown ? formulaSeries(q.formula, series, (buckets as string[]).length) : undefined;
  return { buckets: buckets as string[], series, formula };
}

export async function trends(fork: Fork, s: Scope, q: TrendsSpec): Promise<TrendsResult> {
  const [cur, previous] = await Promise.all([
    period(fork, s, q, q.filters),
    q.compare ? period(fork, s, q, previousPeriod(q.filters)) : undefined,
  ]);
  return { interval: q.interval, ...cur, ...(previous ? { previous } : {}) };
}
