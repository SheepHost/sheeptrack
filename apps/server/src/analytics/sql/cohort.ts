import { FROM_EVENTS, UID, avoidNestedLoops, join, propFilterSql, raw, sql, whereSql, type PropFilter, type Run, type Scope, type Sql } from './common.js';
import { checkSteps, seCte, strictChain, type StepSpec } from './funnel.js';
import { revenueOutcomes, type RevenueOutcomes, type RevenueSpec } from './revenue.js';

export type CohortRule =
  | { type: 'person'; key: string; op: PropFilter['op']; value?: unknown }
  | { type: 'event'; event: string; /** "did the event" comparison, default at least once */ op?: 'gte' | 'gt' | 'eq' | 'lte' | 'lt'; count?: number; days: number; properties?: PropFilter[] };
export interface CohortDefinition { match: 'all' | 'any'; rules: CohortRule[] }

const CMP = { gte: sql`>=`, gt: sql`>`, eq: sql`=`, lte: sql`<=`, lt: sql`<` } as const;

function ruleSql(s: Scope, r: CohortRule, now: Date): Sql {
  if (r.type === 'person') {
    // persons.traits is exposed as `props` so the shared property filters apply unchanged.
    return sql`SELECT e.distinct_id AS uid FROM (SELECT distinct_id, traits AS props FROM persons WHERE project_id = ${s.projectId}::uuid) e WHERE ${propFilterSql({ key: r.key, op: r.op, value: r.value })}`;
  }
  const from = new Date(now.getTime() - r.days * 86400_000);
  const f = { from, to: new Date(now.getTime() + 60_000) };
  // Users who did the event zero times cannot be listed: "lt"/"lte"/"eq" compare among users who did it at least once.
  return sql`SELECT ${UID} AS uid FROM ${FROM_EVENTS}
    WHERE ${whereSql(s, f, [sql`e.name = ${r.event}::text`, ...(r.properties ?? []).map(propFilterSql)])}
    GROUP BY 1 HAVING count(*) ${CMP[r.op ?? 'gte']} ${r.count ?? 1}::int`;
}

/** Unified ids matching the rules (dynamic cohort evaluation), at most `limit`. */
export async function cohortUids(run: Run, s: Scope, d: CohortDefinition, limit: number, now = new Date()): Promise<string[]> {
  if (!d.rules?.length) return [];
  const body = join(d.rules.map((r) => sql`(${ruleSql(s, r, now)})`), d.match === 'any' ? ' UNION ' : ' INTERSECT ');
  return (await run<{ uid: string }>(sql`SELECT uid FROM (${body}) x LIMIT ${limit}::int`)).map((r) => r.uid);
}

// ---------- experiments ----------

/** People seen in the period, how many did the goal event (0 without one), and the first event of the period. */
export interface GoalReach { people: number; converted: number; firstAt: Date | null }
export interface ReachSpec { from: Date; to: Date; environment?: string; event?: string; properties?: PropFilter[] }

export async function goalReach(run: Run, s: Scope, q: ReachSpec): Promise<GoalReach> {
  const f = { from: q.from, to: q.to, environment: q.environment };
  const goal = q.event
    ? sql`SELECT DISTINCT e.distinct_id AS did FROM events e WHERE ${whereSql(s, f, [sql`e.name = ${q.event}::text`, ...(q.properties ?? []).map(propFilterSql)])}`
    : sql`SELECT NULL::text AS did WHERE false`;
  await avoidNestedLoops(run);
  // Raw ids first (index-only scan), then the unified id, as for the people affected by an error.
  const [r] = await run<{ people: number; converted: number; first_at: Date | null }>(sql`
    WITH seen AS (SELECT e.distinct_id AS did, min(e.ts) AS t FROM events e WHERE ${whereSql(s, f)} GROUP BY 1),
    goal AS (${goal}),
    u AS (SELECT COALESCE(il.distinct_id, seen.did) AS uid, min(seen.t) AS t, bool_or(goal.did IS NOT NULL) AS hit
      FROM seen LEFT JOIN goal ON goal.did = seen.did LEFT JOIN identity_links il ON il.project_id = ${s.projectId}::uuid AND il.anonymous_id = seen.did
      GROUP BY 1)
    SELECT count(*)::int AS people, count(*) FILTER (WHERE hit)::int AS converted, min(t) AS first_at FROM u`);
  return { people: Number(r.people), converted: Number(r.converted), firstAt: r.first_at };
}

export type ExperimentGoal =
  | { kind: 'event'; event: string; properties?: PropFilter[] }
  | { kind: 'funnel'; steps: StepSpec[] };
export interface ExposureSpec {
  flagKey: string;
  from: Date;
  to: Date;
  goal: ExperimentGoal;
  /** Conversion must happen within this many seconds of the exposure (event goal) / of the first step (funnel goal). Default: until `to`. */
  windowSeconds?: number;
  environment?: string;
}
export interface VariantOutcome { variant: string; exposed: number; converted: number }

/** First `$feature_flag_called` per user = exposure. Users who saw several variants are left out (they pollute both arms). */
const expoCte = (s: Scope, q: Omit<ExposureSpec, 'goal'>): Sql => sql`expo AS MATERIALIZED (
  SELECT uid, (array_agg(v ORDER BY ts))[1] AS variant, min(ts) AS t0 FROM (
    SELECT ${UID} AS uid, e.ts, COALESCE(e.props ->> 'variant', e.props ->> 'enabled') AS v
    FROM ${FROM_EVENTS}
    WHERE ${whereSql(s, { from: q.from, to: q.to, environment: q.environment }, [sql`e.name = '$feature_flag_called'`, sql`e.props ->> 'flag' = ${q.flagKey}::text`])}) x
  WHERE v IS NOT NULL GROUP BY uid HAVING count(DISTINCT v) = 1)`;

export async function exposureOutcomes(run: Run, s: Scope, q: ExposureSpec): Promise<VariantOutcome[]> {
  const win = q.windowSeconds;
  let body: Sql;
  if (q.goal.kind === 'event') {
    const g = q.goal;
    body = sql`WITH ${expoCte(s, q)},
      goal AS MATERIALIZED (SELECT ${UID} AS uid, e.ts FROM ${FROM_EVENTS}
               WHERE ${whereSql(s, { from: q.from, to: q.to, environment: q.environment }, [sql`e.name = ${g.event}::text`, ...(g.properties ?? []).map(propFilterSql)])}),
      conv AS (SELECT DISTINCT x.uid FROM expo x JOIN goal g ON g.uid = x.uid AND g.ts >= x.t0
               ${win ? sql`AND g.ts <= x.t0 + ${win}::int * interval '1 second'` : sql``})
      SELECT x.variant, count(*)::int AS exposed, (count(c.uid))::int AS converted
      FROM expo x LEFT JOIN conv c ON c.uid = x.uid GROUP BY x.variant`;
  } else {
    checkSteps(q.goal.steps);
    // No window = until `to` (strictChain would otherwise apply the 14-day funnel default).
    const spec = { filters: { from: q.from, to: q.to, environment: q.environment }, steps: q.goal.steps, windowSeconds: win ?? Math.ceil((q.to.getTime() - q.from.getTime()) / 1000) };
    const { ctes, last } = strictChain(spec, false, true);
    body = sql`WITH ${expoCte(s, q)}, ${seCte(s, spec, false)}, ${ctes},
      done AS (SELECT bd, count(*)::int AS n FROM ${raw(`s${last}`)} GROUP BY bd)
      SELECT x.variant, count(*)::int AS exposed, COALESCE(max(d.n), 0)::int AS converted
      FROM expo x LEFT JOIN done d ON d.bd = x.variant GROUP BY x.variant`;
  }
  await avoidNestedLoops(run);
  const rows = await run<VariantOutcome>(body);
  return rows.map((r) => ({ variant: r.variant, exposed: Number(r.exposed), converted: Number(r.converted) })).sort((a, b) => a.variant.localeCompare(b.variant));
}

/** Revenue goal: what each exposed person bought after the exposure (inside the window when there is one), per variant. */
export async function exposureRevenue(run: Run, s: Scope, q: Omit<ExposureSpec, 'goal'>, r: RevenueSpec): Promise<RevenueOutcomes> {
  await avoidNestedLoops(run);
  return revenueOutcomes(run, s, { from: q.from, to: q.to, environment: q.environment }, r, expoCte(s, q), q.windowSeconds);
}
