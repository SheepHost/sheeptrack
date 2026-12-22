import { FROM_EVENTS, UID, avoidNestedLoops, num, raw, sql, whereSql, type Run, type Scope } from './common.js';
import { DEFAULT_WINDOW_S, checkSteps, funnelOutcomeCtes, type FunnelSpec } from './funnel.js';

export interface CorrelationSpec extends Omit<FunnelSpec, 'breakdown' | 'compare' | 'order'> {
  /** Items seen by fewer users than this are ignored (default 5). */
  minUsers?: number;
  limit?: number;
  /** Event items only: the property items (key = value pairs of the first step) are personal data for a restricted member. */
  eventsOnly?: boolean;
}
export interface CorrelationItem {
  kind: 'property' | 'event';
  /** Property key (kind = property) or event name. */
  key: string;
  /** Property value (kind = property only). */
  value?: string;
  successWith: number; successWithout: number; failureWith: number; failureWithout: number;
  oddsRatio: number;
  /** success: associated with converting; failure: associated with dropping off. */
  correlation: 'success' | 'failure';
}
export interface CorrelationResult {
  successUsers: number; failureUsers: number; items: CorrelationItem[];
  /** Set when property items were left out (custom role without view_personal_data). */
  propertiesWithheld?: true;
}

/** Odds ratio of a 2x2 table; Haldane-Anscombe (+0.5 on every cell) only when a cell is zero. */
export function oddsRatio(a: number, b: number, c: number, d: number): number {
  const z = a === 0 || b === 0 || c === 0 || d === 0;
  const k = z ? 0.5 : 0;
  return ((a + k) * (d + k)) / ((b + k) * (c + k));
}

/**
 * Properties of the first-step event and events performed during the conversion window, split by funnel outcome.
 * Population = users who did step 1; success = reached the last step (strict order).
 */
export async function correlation(run: Run, s: Scope, q: CorrelationSpec): Promise<CorrelationResult> {
  checkSteps(q.steps);
  const win = q.windowSeconds ?? DEFAULT_WINDOW_S;
  const { ctes, last } = funnelOutcomeCtes(s, q as FunnelSpec);
  const minUsers = q.minUsers ?? 5;
  const stepNames = [...new Set(q.steps.map((st) => st.event))];
  const limit = Math.min(q.limit ?? 30, 200);
  // Counted, filtered (minUsers) and ranked by |ln odds ratio| in SQL: a property-rich funnel has far more (key, value) pairs than it returns.
  const z = sql`(CASE WHEN sw = 0 OR swo = 0 OR fw = 0 OR fwo = 0 THEN 0.5 ELSE 0 END)`;
  await avoidNestedLoops(run);
  const rows = await run<{ su: number; fu: number; kind: 'property' | 'event' | null; k: string; v: string | null; sw: number; fw: number }>(sql`
    WITH ${ctes},
    pop AS (SELECT s1.uid, s1.t1, s1.fp, (sl.uid IS NOT NULL) AS ok FROM s1 LEFT JOIN ${raw(`s${last}`)} sl ON sl.uid = s1.uid),
    tot AS (SELECT (count(*) FILTER (WHERE ok))::int AS su, (count(*) FILTER (WHERE NOT ok))::int AS fu FROM pop),
    items AS (
      SELECT 'property'::text AS kind, kv.key AS k, kv.value AS v, (count(DISTINCT uid) FILTER (WHERE ok))::int AS sw, (count(DISTINCT uid) FILTER (WHERE NOT ok))::int AS fw
      FROM pop, LATERAL jsonb_each_text(pop.fp) kv
      WHERE ${!q.eventsOnly}::boolean AND jsonb_typeof(pop.fp) = 'object' AND length(kv.value) <= 100 AND kv.key NOT IN ('url', 'referrer', 'title', 'path', 'selector')
      GROUP BY kv.key, kv.value
      UNION ALL
      SELECT 'event'::text, e.name, NULL::text, (count(DISTINCT p.uid) FILTER (WHERE p.ok))::int, (count(DISTINCT p.uid) FILTER (WHERE NOT p.ok))::int
      FROM ${FROM_EVENTS} JOIN pop p ON p.uid = ${UID} AND e.ts >= p.t1 AND e.ts <= p.t1 + ${win}::int * interval '1 second'
      WHERE ${whereSql(s, q.filters, [sql`e.name <> ALL(${stepNames}::text[])`])}
      GROUP BY e.name),
    kept AS (SELECT i.*, t.su - i.sw AS swo, t.fu - i.fw AS fwo FROM items i, tot t WHERE i.sw + i.fw >= ${minUsers}::int)
    SELECT t.su, t.fu, x.kind, x.k, x.v, x.sw, x.fw FROM tot t LEFT JOIN LATERAL (
      SELECT kind, k, v, sw, fw FROM kept
      ORDER BY abs(ln(((sw + ${z}) * (fwo + ${z}))::float8 / ((swo + ${z}) * (fw + ${z})))) DESC, k, v
      LIMIT ${limit}::int) x ON true`);
  const successUsers = num(rows[0]?.su), failureUsers = num(rows[0]?.fu);
  const items = rows.filter((r) => r.kind).map((r): CorrelationItem => {
    const successWith = num(r.sw), failureWith = num(r.fw);
    const successWithout = successUsers - successWith, failureWithout = failureUsers - failureWith;
    const or = oddsRatio(successWith, successWithout, failureWith, failureWithout);
    return { kind: r.kind!, key: r.k, ...(r.kind === 'property' ? { value: r.v ?? '' } : {}), successWith, successWithout, failureWith, failureWithout, oddsRatio: or, correlation: or >= 1 ? 'success' : 'failure' };
  });
  return { successUsers, failureUsers, items, ...(q.eventsOnly ? { propertiesWithheld: true as const } : {}) };
}
