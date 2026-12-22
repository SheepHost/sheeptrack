import { FROM_EVENTS, UID, avoidNestedLoops, join, num, preferHash, previousPeriod, propFilterSql, raw, sql, whereSql, QueryError, type Filters, type PropFilter, type Run, type Scope, type Sql } from './common.js';
import { REVENUE_COLS, purchasesSql, toRevenue, type Revenue, type RevenueRow, type RevenueSpec } from './revenue.js';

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
  /** Dropped-users list only: keep the users of this breakdown group (the value of their first-step event), as the group on screen. */
  breakdownValue?: string;
  /** Comparison only: how long after the end of the period the later steps may still happen, when shorter than the window (see `lagSince`). */
  maxLagMs?: number;
  /** The project's revenue setting: each group then carries what the people who reached the last step bought. */
  revenue?: RevenueSpec;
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
export interface FunnelGroup {
  breakdown?: string; steps: FunnelStep[]; conversionRate: number | null; medianConversionSeconds: number | null;
  /** Purchases of the people who reached the last step, from their first step to the end of the conversion window. Absent when revenue is not set up. */
  revenue?: Revenue;
}
export interface FunnelResult { order: 'strict' | 'loose'; windowSeconds: number; groups: FunnelGroup[]; previous?: { groups: FunnelGroup[] } }
export interface DroppedUser { distinctId: string; sessionId: string | null; lastEventAt: string }

export const DEFAULT_WINDOW_S = 14 * 86400;

export function checkSteps(steps: StepSpec[]) {
  if (steps.length < 2 || steps.length > 10) throw new QueryError('A funnel has 2 to 10 steps');
  if (steps[0].optional || steps[steps.length - 1].optional) throw new QueryError('First and last steps cannot be optional');
}

/**
 * `se`: one row per (user, matching step, event). One index range scan per step (an event matching several steps yields several rows).
 * `eid` = the event id: with `ts` it is the total order of the strict chain (two events of the same millisecond are not tied).
 */
export function seCte(s: Scope, q: FunnelSpec, withProps: boolean, withSession = false, extend = false): Sql {
  // Thin rows matter: se is materialized, and spilling it to disk dominates the cost of a month-long funnel.
  const cols = (bd: Sql) => sql`${UID} AS uid, e.ts, e.id AS eid${withSession ? sql`, e.session_id` : sql``}${q.breakdown ? sql`, ${bd} AS bd` : sql``}${withProps ? sql`, e.props` : sql``}`;
  const bdExpr = q.breakdown ? sql`COALESCE(e.props ->> ${q.breakdown.property}::text, '(none)')` : sql``;
  // With `extend`, a conversion that starts inside the period may complete after its end, within the window (like retention):
  // only the first step is bound to [from, to); the later steps are read up to `to` + window, never past now.
  const later = extend ? { ...q.filters, to: funnelScanEnd(q) } : q.filters;
  const branches = q.steps.map((st, i) => sql`
    SELECT ${cols(bdExpr)}, ${i + 1}::int AS step
    FROM ${FROM_EVENTS}
    WHERE ${whereSql(s, i === 0 ? q.filters : later, [sql`e.name = ${st.event}::text`, ...(st.properties ?? []).map(propFilterSql)])}`);
  return sql`se AS MATERIALIZED (${join(branches, ' UNION ALL ')})`;
}

/** End of the scan of the steps after the first: the end of the period plus the conversion window, capped at now (plus a day of clock skew). */
export function funnelScanEnd(q: FunnelSpec): Date {
  const to = q.filters.to.getTime();
  const end = Math.min(to + Math.min((q.windowSeconds ?? DEFAULT_WINDOW_S) * 1000, q.maxLagMs ?? Infinity), Date.now() + 86400_000);
  return new Date(Math.max(to, end));
}

/**
 * How long ago the period on screen ended: the time its last users have had to convert. The period it is compared with gets no more
 * (`maxLagMs`), or its users, who had days more to finish, would make every recent period look like a drop.
 */
export const lagSince = (to: Date, now = Date.now()): number => Math.max(0, now - to.getTime());

const bdAgg = (q: FunnelSpec): Sql => (q.breakdown ? sql`(array_agg(bd ORDER BY ts, eid))[1]` : sql`''::text`);

/**
 * (ts, id) of an event as one text whose byte order is the order of the pair: 17 digits of microseconds since the epoch, then the uuid
 * (lowercase hex, same length): `min()` of it is the earliest event, with the lowest id among those of the same instant, in one plain
 * aggregate pass (no ordered aggregate, which sorts every event, and no second join on `se`, which the planner mistakes for a few rows).
 */
const PACK_TS_DIGITS = 17;
const PACK_LEN = PACK_TS_DIGITS + 36;
const packKey = (ts: Sql, id: Sql): Sql =>
  sql`(lpad(LEAST(GREATEST((extract(epoch FROM ${ts}) * 1000000)::bigint, 0), 99999999999999999)::text, ${PACK_TS_DIGITS}::int, '0') || ${id}::text)`;
/** `min(key)` in the byte order of the "C" collation, whatever the database collation is. */
const minKey = (key: Sql): Sql => sql`min(${key} COLLATE "C")`;
const keyTs = (k: Sql): Sql => sql`('epoch'::timestamptz + substr(${k}, 1, ${PACK_TS_DIGITS}::int)::bigint * interval '1 microsecond')`;
const keyId = (k: Sql): Sql => sql`substr(${k}, ${PACK_TS_DIGITS + 1}::int, 36)::uuid`;

/**
 * Greedy earliest-match chain: stage k joins the earliest step-k event after the event of the previous required stage, inside the window.
 * "After" is the order (ts, id), a total order: events of the same millisecond (signup_started then signup_completed in one tick,
 * future timestamps clamped to the same `now`) are no longer all ignored, and one physical event never satisfies two consecutive stages
 * (a funnel `a > a` needs two distinct `a` events). Which of two same-instant events comes first is the one with the lower id: with
 * client ids that are random after the millisecond (uuid v7 of the SDKs, no per-ms counter) that is arbitrary, so such a pair chains
 * only when its ids happen to be in the order of the funnel. `cur`/`curid` = (ts, id) of the event the user is at; `did` = stage done.
 *
 * Optional steps never change who reaches the required steps: the required stages are chained as if the optional steps were not there
 * (an optional event done late, after the next step, can no longer make a user drop). An optional step counts as done when the user did
 * it in order: after the previous step they went through (the previous required step, or the previous optional step when they did it)
 * and before the event the chain matched for the next required step (its earliest one), inside the window. A user who never reached the next required step has done the
 * optional step when it happened after the previous one, inside the window. Several optional steps in a row are matched in their order,
 * earliest event first. Every stage `s{k}` holds one row per user who reached step k (an optional stage: everyone who reached the step
 * before it), with `did` false when an optional step was skipped.
 */
export function strictChain(q: FunnelSpec, withProps: boolean, exposure = false): { ctes: Sql; last: number } {
  const win = q.windowSeconds ?? DEFAULT_WINDOW_S;
  const fp = withProps ? sql`, (array_agg(props ORDER BY ts, eid))[1] AS fp` : sql``;
  const mk = sql`g.mk`;
  const carry = (a: string) => raw(`${a}.uid, ${a}.t1, ${a}.bd${withProps ? `, ${a}.fp` : ''}`);
  // Experiments: only first-step events after the user's exposure count, and the breakdown is the exposed variant.
  const required: Sql[] = [exposure
    ? sql`s1 AS (
    SELECT g.uid, ${keyTs(mk)} AS t1, ${keyTs(mk)} AS cur, ${keyId(mk)} AS curid, true AS did, g.bd
    FROM (SELECT se.uid, ${minKey(packKey(sql`se.ts`, sql`se.eid`))} AS mk, x.variant AS bd
          FROM se JOIN expo x ON x.uid = se.uid AND se.ts >= x.t0 WHERE se.step = 1 GROUP BY se.uid, x.variant) g)`
    : withProps
      ? sql`s1 AS (
    SELECT uid, min(ts) AS t1, min(ts) AS cur, (array_agg(eid ORDER BY ts, eid))[1] AS curid, true AS did, ${bdAgg(q)} AS bd${fp}
    FROM se WHERE step = 1 GROUP BY uid)`
      // The breakdown value of the earliest event rides in the key, after the fixed-width (ts, id) prefix.
      : sql`s1 AS (
    SELECT g.uid, ${keyTs(mk)} AS t1, ${keyTs(mk)} AS cur, ${keyId(mk)} AS curid, true AS did, ${q.breakdown ? sql`substr(g.mk, ${PACK_LEN + 1}::int)` : sql`''::text`} AS bd
    FROM (SELECT uid, ${minKey(q.breakdown ? sql`${packKey(sql`ts`, sql`eid`)} || bd` : packKey(sql`ts`, sql`eid`))} AS mk FROM se WHERE step = 1 GROUP BY uid) g)`];
  const optional: Sql[] = [];
  let prevReq = 1;
  q.steps.forEach((st, i) => {
    if (i === 0 || st.optional) return;
    const k = i + 1;
    required.push(sql`${raw(`s${k}`)} AS (
      SELECT ${carry('g')}, ${keyTs(mk)} AS cur, ${keyId(mk)} AS curid, true AS did
      FROM (SELECT ${carry('p')}, ${minKey(packKey(sql`x.ts`, sql`x.eid`))} AS mk
        FROM ${raw(`s${prevReq}`)} p JOIN se x
          ON x.uid = p.uid AND x.step = ${k}::int AND (x.ts, x.eid) > (p.cur, p.curid) AND x.ts <= p.t1 + ${win}::int * interval '1 second'
        GROUP BY ${carry('p')}) g)`);
    // The optional steps between prevReq and k: done only before the step-k event the chain matched (when the user reached k).
    for (let o = prevReq + 1; o < k; o++) {
      optional.push(sql`${raw(`s${o}`)} AS (
        SELECT ${carry('g')}, COALESCE(${keyTs(mk)}, g.cur) AS cur, COALESCE(${keyId(mk)}, g.curid) AS curid, (g.mk IS NOT NULL) AS did
        FROM (SELECT ${carry('p')}, p.cur, p.curid, ${minKey(packKey(sql`x.ts`, sql`x.eid`))} AS mk
          FROM ${raw(`s${o - 1}`)} p LEFT JOIN ${raw(`s${k}`)} n ON n.uid = p.uid AND n.bd = p.bd
          LEFT JOIN se x ON x.uid = p.uid AND x.step = ${o}::int AND (x.ts, x.eid) > (p.cur, p.curid) AND x.ts <= p.t1 + ${win}::int * interval '1 second'
            AND (n.uid IS NULL OR (x.ts, x.eid) < (n.cur, n.curid))
          GROUP BY ${carry('p')}, p.cur, p.curid) g)`);
    }
    prevReq = k;
  });
  return { ctes: join([...required, ...optional], ', '), last: q.steps.length };
}

/** `k` 1..n: a step. `k` 0: revenue of the group (n = buyers, did = purchases, med = amount), one row per currency and one for all of them. */
type Row = { k: number; bd: string; n: number; did: number; med: number | null; cur: string | null };

/**
 * Revenue rows of the people of `reached` (uid, bd, t0): their purchases from t0 to the end of the conversion window, read with the
 * filters of the funnel. One more range scan on the purchase event, joined by hash.
 */
function revenueRows(s: Scope, q: FunnelSpec, r: RevenueSpec, reached: Sql): Sql {
  const win = q.windowSeconds ?? DEFAULT_WINDOW_S;
  return sql` UNION ALL SELECT 0, bd, buyers, purchases, amount, cur FROM (
    SELECT bd, ${REVENUE_COLS} FROM (
      SELECT f.bd, p.uid, p.amount, p.cur FROM (${purchasesSql(s, { ...q.filters, to: funnelScanEnd(q) }, r)}) p
      JOIN (${reached}) f ON f.uid = p.uid AND p.ts >= f.t0 AND p.ts <= f.t0 + ${win}::int * interval '1 second'
      WHERE p.amount IS NOT NULL) b${inTop(q)}
    GROUP BY GROUPING SETS ((bd), (bd, cur))) rv`;
}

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
      // The breakdown value is the one of the user's earliest first-step event (in any order, the first step is still the one that
      // defines the group): found with a hash join on that timestamp instead of sorting every event.
      // Events of the same instant are told apart by id, like the strict chain (lowest id first): the sort only covers the few rows at that
      // instant, never every event, and the value no longer depends on the text order of the breakdown values.
      ? sql`SELECT u.*, b.bd FROM (SELECT uid, ${fcols} FROM se GROUP BY uid) u
            JOIN (SELECT s.uid, (array_agg(s.bd ORDER BY s.eid))[1] AS bd FROM se s JOIN (SELECT uid, min(ts) AS t0 FROM se WHERE step = 1 GROUP BY uid) m ON m.uid = s.uid AND m.t0 = s.ts WHERE s.step = 1 GROUP BY s.uid) b ON b.uid = u.uid`
      : sql`SELECT uid, ''::text AS bd, ${fcols} FROM se GROUP BY uid`}) u)`;
}

function looseRows(s: Scope, q: FunnelSpec): Sql {
  const unions = q.steps.map((st, i) => {
    const k = i + 1;
    const did = i === 0 ? sql`f1 IS NOT NULL` : st.optional ? sql`(${raw(`f${k}`)} IS NOT NULL AND ${raw(`r${k - 1}`)})` : sql`${raw(`r${k}`)}`;
    return sql`SELECT ${k}::int AS k, bd, (count(*) FILTER (WHERE ${i === 0 ? sql`f1 IS NOT NULL` : sql`${raw(`r${k}`)}`}))::int AS n,
        (count(*) FILTER (WHERE ${did}))::int AS did,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${raw(`t${k}`)}) FILTER (WHERE ${i === 0 ? sql`f1 IS NOT NULL` : sql`${raw(`r${k}`)}`}))::float8 AS med, NULL::text AS cur
      FROM calc${inTop(q)} GROUP BY bd`;
  });
  // The window of a loose funnel runs from the earliest of its required steps, whichever it is.
  const req = join(q.steps.flatMap((st, i) => (st.optional ? [] : [sql`${raw(`f${i + 1}`)}`])), ', ');
  const revenue = q.revenue ? revenueRows(s, q, q.revenue, sql`SELECT uid, bd, LEAST(${req}) AS t0 FROM calc WHERE ${raw(`r${q.steps.length}`)}`) : sql``;
  return sql`${join(unions, ' UNION ALL ')}${revenue}`;
}

/** Breakdown values kept (the ones with the most users at step 1), default 10, at most 50. */
export const breakdownLimit = (q: FunnelSpec): number => Math.min(q.breakdown?.limit ?? 10, 50);
/**
 * The `top` CTE: the breakdown values with the most users at step 1 (ties by value, byte order), cut in SQL so that a property with
 * thousands of distinct values never leaves the database. `from` is the relation holding one row per user; `rank` counts the users
 * who did step 1 (as the JS ordering of `assemble` does). The step queries filter on it. Absent without a breakdown.
 */
function topCte(q: FunnelSpec, from: Sql, rank: Sql): Sql {
  return q.breakdown
    ? sql`, top AS MATERIALIZED (SELECT bd FROM ${from} GROUP BY bd ORDER BY ${rank} DESC, bd COLLATE "C" LIMIT ${breakdownLimit(q)}::int)`
    : sql``;
}
const inTop = (q: FunnelSpec): Sql => (q.breakdown ? sql` WHERE bd IN (SELECT bd FROM top)` : sql``);

function assemble(q: FunnelSpec, rows: Row[]): FunnelGroup[] {
  const bds = new Map<string, Row[]>();
  const bought = new Map<string, RevenueRow[]>();
  for (const r of rows) if (r.k === 0) bought.set(r.bd, [...(bought.get(r.bd) ?? []), { cur: r.cur, amount: r.med, buyers: r.n, purchases: r.did }]);
  for (const r of rows) if (r.k > 0) bds.set(r.bd, [...(bds.get(r.bd) ?? []), r]);
  const limit = breakdownLimit(q); // already applied in SQL; kept as the display order's bound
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
    return { ...(q.breakdown ? { breakdown: bd } : {}), steps, conversionRate: lastStep.conversionFromFirst, medianConversionSeconds: lastStep.medianSecondsFromFirst, ...(q.revenue ? { revenue: toRevenue(bought.get(bd) ?? [], q.revenue) } : {}) };
  });
}

async function runFunnel(run: Run, s: Scope, q: FunnelSpec): Promise<FunnelGroup[]> {
  await preferHash(run);
  await avoidNestedLoops(run);
  checkSteps(q.steps);
  const body = q.order === 'loose' ? sql`WITH ${seCte(s, q, false, false, true)}, ${looseCalc(q)}${topCte(q, sql`calc`, sql`count(f1)`)} ${looseRows(s, q)}` : strictRowsFor(s, q);
  return assemble(q, (await run<Row>(body)).map((r) => ({ ...r, k: num(r.k), n: num(r.n), did: num(r.did), med: r.med === null ? null : Number(r.med) })));
}

function strictRowsFor(s: Scope, q: FunnelSpec): Sql {
  const { ctes, last } = strictChain(q, false);
  const unions = Array.from({ length: last }, (_, i) => sql`
    SELECT ${i + 1}::int AS k, bd, count(*)::int AS n, (count(*) FILTER (WHERE did))::int AS did,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM cur - t1)) FILTER (WHERE did))::float8 AS med, NULL::text AS cur
    FROM ${raw(`s${i + 1}`)}${inTop(q)} GROUP BY bd`);
  return sql`WITH ${seCte(s, q, false, false, true)}, ${ctes}${topCte(q, sql`s1`, sql`count(*)`)} ${join(unions, ' UNION ALL ')}${
    q.revenue ? revenueRows(s, q, q.revenue, sql`SELECT uid, bd, t1 AS t0 FROM ${raw(`s${last}`)}`) : sql``}`;
}

export async function funnel(fork: <T>(fn: (run: Run) => Promise<T>) => Promise<T>, s: Scope, q: FunnelSpec): Promise<FunnelResult> {
  const [groups, previous] = await Promise.all([
    fork((run) => runFunnel(run, s, q)),
    q.compare ? fork((run) => runFunnel(run, s, { ...q, filters: previousPeriod(q.filters, s.tz), maxLagMs: lagSince(q.filters.to) })) : undefined,
  ]);
  return { order: q.order ?? 'strict', windowSeconds: q.windowSeconds ?? DEFAULT_WINDOW_S, groups, ...(previous ? { previous: { groups: previous } } : {}) };
}

/** ` AND <bd> = value` when the list is narrowed to one breakdown group (only meaningful with a breakdown); nothing otherwise. */
const inGroup = (q: FunnelSpec, bd: Sql): Sql => (q.breakdown && q.breakdownValue !== undefined ? sql` AND ${bd} = ${q.breakdownValue}::text` : sql``);

/** `WITH ..., last`: one row (uid, session_id, ts) per user who reached step `step - 1` but not `step` (1-based), taken from their last funnel event. */
export function droppedCtes(s: Scope, q: FunnelSpec, step: number): Sql {
  checkSteps(q.steps);
  if (!Number.isInteger(step) || step < 2 || step > q.steps.length) throw new QueryError('step must be between 2 and the number of steps');
  if (q.steps[step - 1].optional) throw new QueryError('Users cannot drop at an optional step');
  const pre = q.order === 'loose'
    ? sql`WITH ${seCte(s, q, false, true, true)}, ${looseCalc(q)}, dropped AS (SELECT uid FROM calc WHERE ${raw(`r${step - 1}`)} AND NOT ${raw(`r${step}`)}${inGroup(q, sql`bd`)})`
    : sql`WITH ${seCte(s, q, false, true, true)}, ${strictChain(q, false).ctes}, dropped AS (
        SELECT p.uid FROM ${raw(`s${step - 1}`)} p LEFT JOIN ${raw(`s${step}`)} c ON c.uid = p.uid WHERE c.uid IS NULL${inGroup(q, sql`p.bd`)})`;
  // The user's last event in the order of the strict chain, (ts, id): without the id, two events of the same instant in two sessions
  // would make the returned session depend on the plan.
  return sql`${pre}, last AS (
      SELECT DISTINCT ON (x.uid) x.uid, x.session_id, x.ts FROM se x JOIN dropped d ON d.uid = x.uid WHERE x.step < ${step}::int
      ORDER BY x.uid, x.ts DESC, x.eid DESC)`;
}

/** Users who dropped at `step`, with the session of their last funnel event (UC2: replay link). */
export async function funnelDropped(run: Run, s: Scope, q: FunnelSpec, step: number, limit: number, offset: number): Promise<{ total: number; users: DroppedUser[] }> {
  const ctes = droppedCtes(s, q, step);
  await avoidNestedLoops(run);
  const rows = await run<{ uid: string; session_id: string | null; ts: Date; total: bigint }>(sql`
    ${ctes}
    SELECT uid, session_id, ts, count(*) OVER () AS total FROM last ORDER BY ts DESC, uid LIMIT ${limit}::int OFFSET ${offset}::int`);
  let total = rows.length ? num(rows[0].total) : 0;
  // An offset past the last row returns nothing, so the window count is lost: ask for the total on its own (pagination needs it).
  if (!rows.length && offset > 0) {
    const [c] = await run<{ total: bigint }>(sql`${ctes} SELECT count(*) AS total FROM last`);
    total = c ? num(c.total) : 0;
  }
  return { total, users: rows.map((r) => ({ distinctId: r.uid, sessionId: r.session_id, lastEventAt: new Date(r.ts).toISOString() })) };
}

/** Funnel users with a success flag, used by correlation (strict order). `fp` = properties of the first step event. */
export function funnelOutcomeCtes(s: Scope, q: FunnelSpec): { ctes: Sql; last: number } {
  const { ctes, last } = strictChain(q, true);
  return { ctes: sql`${seCte(s, q, true, false, true)}, ${ctes}`, last };
}
