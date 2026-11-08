import { FROM_EVENTS, UID, and, join, num, preferHash, previousPeriod, propFilterSql, raw, sql, whereSql, QueryError, type Filters, type PropFilter, type Run, type Scope, type Sql } from './common.js';

export interface StepSpec { event: string; properties?: PropFilter[]; optional?: boolean }
export interface FunnelSpec {
  filters: Filters;
  steps: StepSpec[];
  /** Conversion window counted from the first step (seconds, default 14 days). */
  windowSeconds?: number;
  /** strict = steps in the declared order; loose = every step done, in any order. */
  order?: 'strict' | 'loose';
  breakdown?: { property: string; limit?: number };
  compare?: boolean;
}
export interface FunnelStep {
  index: number; event: string; optional: boolean;
  /** Users who did this step (optional steps: those who did it, others skip it). */
  count: number;
  /** Users who went through the step (did it, or skipped it when optional). */
  reached: number;
  conversionFromPrevious: number | null;
  conversionFromFirst: number | null;
  dropOff: number;
  medianSecondsFromFirst: number | null;
}
export interface FunnelGroup { breakdown?: string; steps: FunnelStep[]; conversionRate: number | null; medianConversionSeconds: number | null }
export interface FunnelResult { order: 'strict' | 'loose'; windowSeconds: number; groups: FunnelGroup[]; previous?: { groups: FunnelGroup[] } }
export interface DroppedUser { distinctId: string; sessionId: string | null; lastEventAt: string }

export const DEFAULT_WINDOW_S = 14 * 86400;

export function checkSteps(steps: StepSpec[]) {
  if (steps.length < 2 || steps.length > 10) throw new QueryError('A funnel has 2 to 10 steps');
  if (steps[0].optional || steps[steps.length - 1].optional) throw new QueryError('First and last steps cannot be optional');
}

/** `se`: one row per (user, matching step, event). One index range scan per step (an event matching several steps yields several rows). */
export function seCte(s: Scope, q: FunnelSpec, withProps: boolean, withSession = false): Sql {
  // Thin rows matter: se is materialized, and spilling it to disk dominates the cost of a month-long funnel.
  const cols = (bd: Sql) => sql`${UID} AS uid, e.ts${withSession ? sql`, e.session_id` : sql``}${q.breakdown ? sql`, ${bd} AS bd` : sql``}${withProps ? sql`, e.props` : sql``}`;
  const bdExpr = q.breakdown ? sql`COALESCE(e.props ->> ${q.breakdown.property}::text, '(none)')` : sql``;
  const branches = q.steps.map((st, i) => sql`
    SELECT ${cols(bdExpr)}, ${i + 1}::int AS step
    FROM ${FROM_EVENTS}
    WHERE ${whereSql(s, q.filters, [sql`e.name = ${st.event}::text`, ...(st.properties ?? []).map(propFilterSql)])}`);
  return sql`se AS MATERIALIZED (${join(branches, ' UNION ALL ')})`;
}

const bdAgg = (q: FunnelSpec): Sql => (q.breakdown ? sql`(array_agg(bd ORDER BY ts))[1]` : sql`''::text`);

/** Greedy earliest-match chain: stage k joins the earliest step-k event after the stage k-1 event, inside the window. */
export function strictChain(q: FunnelSpec, withProps: boolean, exposure = false): { ctes: Sql; last: number } {
  const win = q.windowSeconds ?? DEFAULT_WINDOW_S;
  const fp = withProps ? sql`, (array_agg(props ORDER BY ts))[1] AS fp` : sql``;
  // Experiments: only first-step events after the user's exposure count, and the breakdown is the exposed variant.
  const parts: Sql[] = [exposure
    ? sql`s1 AS (
    SELECT se.uid, min(se.ts) AS t1, min(se.ts) AS cur, true AS did, x.variant AS bd
    FROM se JOIN expo x ON x.uid = se.uid AND se.ts >= x.t0 WHERE se.step = 1 GROUP BY se.uid, x.variant)`
    : q.breakdown && !withProps
      // Breakdown of the first step event: hash join on its timestamp instead of an ordered aggregate (which sorts every event).
      ? sql`s1 AS (
    SELECT t.uid, t.t1, t.t1 AS cur, true AS did, x.bd FROM (SELECT uid, min(ts) AS t1 FROM se WHERE step = 1 GROUP BY uid) t
    JOIN (SELECT uid, ts, max(bd) AS bd FROM se WHERE step = 1 GROUP BY uid, ts) x ON x.uid = t.uid AND x.ts = t.t1)`
      : sql`s1 AS (
    SELECT uid, min(ts) AS t1, min(ts) AS cur, true AS did, ${bdAgg(q)} AS bd${fp}
    FROM se WHERE step = 1 GROUP BY uid)`];
  q.steps.forEach((st, i) => {
    if (i === 0) return;
    const k = i + 1;
    parts.push(sql`${raw(`s${k}`)} AS (
      SELECT p.uid, p.t1, p.bd${withProps ? sql`, p.fp` : sql``}, COALESCE(min(x.ts), p.cur) AS cur, (min(x.ts) IS NOT NULL) AS did
      FROM ${raw(`s${k - 1}`)} p ${st.optional ? sql`LEFT` : sql`INNER`} JOIN se x
        ON x.uid = p.uid AND x.step = ${k}::int AND x.ts > p.cur AND x.ts <= p.t1 + ${win}::int * interval '1 second'
      GROUP BY p.uid, p.t1, p.bd${withProps ? sql`, p.fp` : sql``}, p.cur)`);
  });
  return { ctes: join(parts, ', '), last: q.steps.length };
}

type Row = { k: number; bd: string; n: number; did: number; med: number | null };

/** Loose order: per user the first time of each step; step k is reached when every required step <= k happened inside one window. */
function looseCalc(q: FunnelSpec): Sql {
  const win = q.windowSeconds ?? DEFAULT_WINDOW_S;
  const fcols = join(q.steps.map((_, i) => sql`min(ts) FILTER (WHERE step = ${i + 1}::int) AS ${raw(`f${i + 1}`)}`), ', ');
  const rcols = q.steps.map((_, k) => {
    const req = q.steps.slice(0, k + 1).map((st, i) => ({ st, i })).filter((x) => !x.st.optional).map((x) => sql`${raw(`f${x.i + 1}`)}`);
    const present = join(req.map((c) => sql`${c} IS NOT NULL`), ' AND ');
    const g = req.length > 1 ? sql`GREATEST(${join(req, ', ')}) - LEAST(${join(req, ', ')})` : sql`interval '0'`;
    return sql`(${present} AND ${g} <= ${win}::int * interval '1 second') AS ${raw(`r${k + 1}`)},
               extract(epoch FROM ${req.length > 1 ? sql`GREATEST(${join(req, ', ')}) - LEAST(${join(req, ', ')})` : sql`interval '0'`}) AS ${raw(`t${k + 1}`)}`;
  });
  return sql`calc AS (SELECT uid, bd, ${join(q.steps.map((_, i) => sql`${raw(`f${i + 1}`)}`), ', ')}, ${join(rcols, ', ')}
    FROM (${q.breakdown
      // The breakdown value is the one of the user's earliest event: found with a hash join on that timestamp instead of sorting every event.
      ? sql`SELECT u.*, b.bd FROM (SELECT uid, min(ts) AS t0, ${fcols} FROM se GROUP BY uid) u
            JOIN (SELECT s.uid, max(s.bd) AS bd FROM se s JOIN (SELECT uid, min(ts) AS t0 FROM se GROUP BY uid) m ON m.uid = s.uid AND m.t0 = s.ts GROUP BY s.uid) b ON b.uid = u.uid`
      : sql`SELECT uid, ''::text AS bd, ${fcols} FROM se GROUP BY uid`}) u)`;
}

function looseRows(q: FunnelSpec): Sql {
  const unions = q.steps.map((st, i) => {
    const k = i + 1;
    const did = i === 0 ? sql`f1 IS NOT NULL` : st.optional ? sql`(${raw(`f${k}`)} IS NOT NULL AND ${raw(`r${k - 1}`)})` : sql`${raw(`r${k}`)}`;
    return sql`SELECT ${k}::int AS k, bd, (count(*) FILTER (WHERE ${i === 0 ? sql`f1 IS NOT NULL` : sql`${raw(`r${k}`)}`}))::int AS n,
        (count(*) FILTER (WHERE ${did}))::int AS did,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${raw(`t${k}`)}) FILTER (WHERE ${i === 0 ? sql`f1 IS NOT NULL` : sql`${raw(`r${k}`)}`}))::float8 AS med
      FROM calc GROUP BY bd`;
  });
  return join(unions, ' UNION ALL ');
}

function assemble(q: FunnelSpec, rows: Row[]): FunnelGroup[] {
  const bds = new Map<string, Row[]>();
  for (const r of rows) bds.set(r.bd, [...(bds.get(r.bd) ?? []), r]);
  const limit = Math.min(q.breakdown?.limit ?? 10, 50);
  const ranked = [...bds.entries()].sort((a, b) => num(b[1].find((r) => r.k === 1)?.n) - num(a[1].find((r) => r.k === 1)?.n) || a[0].localeCompare(b[0])).slice(0, q.breakdown ? limit : 1);
  if (!ranked.length) ranked.push(['', []]);
  return ranked.map(([bd, rs]) => {
    const at = (k: number) => rs.find((r) => r.k === k);
    const first = num(at(1)?.n);
    const steps: FunnelStep[] = q.steps.map((st, i) => {
      const reached = num(at(i + 1)?.n);
      const prev = i === 0 ? null : num(at(i)?.n);
      return {
        index: i + 1, event: st.event, optional: !!st.optional, count: num(at(i + 1)?.did), reached,
        conversionFromPrevious: prev === null ? null : prev ? reached / prev : null,
        conversionFromFirst: first ? reached / first : null,
        dropOff: prev === null ? 0 : prev - reached,
        medianSecondsFromFirst: at(i + 1)?.med ?? null,
      };
    });
    const lastStep = steps[steps.length - 1];
    return { ...(q.breakdown ? { breakdown: bd } : {}), steps, conversionRate: lastStep.conversionFromFirst, medianConversionSeconds: lastStep.medianSecondsFromFirst };
  });
}

async function runFunnel(run: Run, s: Scope, q: FunnelSpec): Promise<FunnelGroup[]> {
  await preferHash(run);
  checkSteps(q.steps);
  const body = q.order === 'loose' ? sql`WITH ${seCte(s, q, false)}, ${looseCalc(q)} ${looseRows(q)}` : strictRowsFor(s, q);
  return assemble(q, (await run<Row>(body)).map((r) => ({ ...r, k: num(r.k), n: num(r.n), did: num(r.did), med: r.med === null ? null : Number(r.med) })));
}

function strictRowsFor(s: Scope, q: FunnelSpec): Sql {
  const { ctes, last } = strictChain(q, false);
  const unions = Array.from({ length: last }, (_, i) => sql`
    SELECT ${i + 1}::int AS k, bd, count(*)::int AS n, (count(*) FILTER (WHERE did))::int AS did,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM cur - t1)) FILTER (WHERE did))::float8 AS med
    FROM ${raw(`s${i + 1}`)} GROUP BY bd`);
  return sql`WITH ${seCte(s, q, false)}, ${ctes} ${join(unions, ' UNION ALL ')}`;
}

export async function funnel(fork: <T>(fn: (run: Run) => Promise<T>) => Promise<T>, s: Scope, q: FunnelSpec): Promise<FunnelResult> {
  const [groups, previous] = await Promise.all([
    fork((run) => runFunnel(run, s, q)),
    q.compare ? fork((run) => runFunnel(run, s, { ...q, filters: previousPeriod(q.filters) })) : undefined,
  ]);
  return { order: q.order ?? 'strict', windowSeconds: q.windowSeconds ?? DEFAULT_WINDOW_S, groups, ...(previous ? { previous: { groups: previous } } : {}) };
}

/** Users who reached step `step - 1` but not `step` (1-based), with the session of their last funnel event (UC2: replay link). */
export async function funnelDropped(run: Run, s: Scope, q: FunnelSpec, step: number, limit: number, offset: number): Promise<{ total: number; users: DroppedUser[] }> {
  checkSteps(q.steps);
  if (!Number.isInteger(step) || step < 2 || step > q.steps.length) throw new QueryError('step must be between 2 and the number of steps');
  if (q.steps[step - 1].optional) throw new QueryError('Users cannot drop at an optional step');
  const pre = q.order === 'loose'
    ? sql`WITH ${seCte(s, q, false, true)}, ${looseCalc(q)}, dropped AS (SELECT uid FROM calc WHERE ${raw(`r${step - 1}`)} AND NOT ${raw(`r${step}`)})`
    : sql`WITH ${seCte(s, q, false, true)}, ${strictChain(q, false).ctes}, dropped AS (
        SELECT p.uid FROM ${raw(`s${step - 1}`)} p LEFT JOIN ${raw(`s${step}`)} c ON c.uid = p.uid WHERE c.uid IS NULL)`;
  const rows = await run<{ uid: string; session_id: string | null; ts: Date; total: bigint }>(sql`
    ${pre}, last AS (
      SELECT DISTINCT ON (x.uid) x.uid, x.session_id, x.ts FROM se x JOIN dropped d ON d.uid = x.uid WHERE x.step < ${step}::int
      ORDER BY x.uid, x.ts DESC)
    SELECT uid, session_id, ts, count(*) OVER () AS total FROM last ORDER BY ts DESC, uid LIMIT ${limit}::int OFFSET ${offset}::int`);
  return { total: rows.length ? num(rows[0].total) : 0, users: rows.map((r) => ({ distinctId: r.uid, sessionId: r.session_id, lastEventAt: new Date(r.ts).toISOString() })) };
}

/** Funnel users with a success flag, used by correlation (strict order). `fp` = properties of the first step event. */
export function funnelOutcomeCtes(s: Scope, q: FunnelSpec): { ctes: Sql; last: number } {
  const { ctes, last } = strictChain(q, true);
  return { ctes: sql`${seCte(s, q, true)}, ${ctes}`, last };
}
