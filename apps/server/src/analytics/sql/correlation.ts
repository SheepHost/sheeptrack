import { FROM_EVENTS, UID, num, raw, sql, whereSql, type Run, type Scope } from './common.js';
import { DEFAULT_WINDOW_S, checkSteps, funnelOutcomeCtes, type FunnelSpec } from './funnel.js';

export interface CorrelationSpec extends Omit<FunnelSpec, 'breakdown' | 'compare' | 'order'> {
  /** Items seen by fewer users than this are ignored (default 5). */
  minUsers?: number;
  limit?: number;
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
export interface CorrelationResult { successUsers: number; failureUsers: number; items: CorrelationItem[] }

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
  const rows = await run<{ kind: 'property' | 'event'; k: string; v: string | null; ok: boolean; n: number }>(sql`
    WITH ${ctes},
    pop AS (SELECT s1.uid, s1.t1, s1.fp, (sl.uid IS NOT NULL) AS ok FROM s1 LEFT JOIN ${raw(`s${last}`)} sl ON sl.uid = s1.uid),
    props AS (
      SELECT 'property'::text AS kind, kv.key AS k, kv.value AS v, ok, count(DISTINCT uid)::int AS n
      FROM pop, LATERAL jsonb_each_text(pop.fp) kv
      WHERE jsonb_typeof(pop.fp) = 'object' AND length(kv.value) <= 100 AND kv.key NOT IN ('url', 'referrer', 'title', 'path', 'selector')
      GROUP BY kv.key, kv.value, ok),
    evs AS (
      SELECT 'event'::text AS kind, e.name AS k, NULL::text AS v, p.ok, count(DISTINCT p.uid)::int AS n
      FROM ${FROM_EVENTS} JOIN pop p ON p.uid = ${UID} AND e.ts >= p.t1 AND e.ts <= p.t1 + ${win}::int * interval '1 second'
      WHERE ${whereSql(s, q.filters, [sql`e.name <> ALL(${stepNames}::text[])`])}
      GROUP BY e.name, p.ok),
    tot AS (SELECT 'total'::text AS kind, NULL::text AS k, NULL::text AS v, ok, count(*)::int AS n FROM pop GROUP BY ok)
    SELECT * FROM props UNION ALL SELECT * FROM evs UNION ALL SELECT * FROM tot`);
  const successUsers = num(rows.find((r) => r.kind === ('total' as string) && r.ok)?.n);
  const failureUsers = num(rows.find((r) => r.kind === ('total' as string) && !r.ok)?.n);
  const by = new Map<string, CorrelationItem>();
  for (const r of rows) {
    if ((r.kind as string) === 'total') continue;
    const id = `${r.kind}\u0000${r.k}\u0000${r.v ?? ''}`;
    const it = by.get(id) ?? { kind: r.kind, key: r.k, ...(r.kind === 'property' ? { value: r.v ?? '' } : {}), successWith: 0, successWithout: 0, failureWith: 0, failureWithout: 0, oddsRatio: 1, correlation: 'success' as const };
    if (r.ok) it.successWith = num(r.n); else it.failureWith = num(r.n);
    by.set(id, it);
  }
  const items = [...by.values()]
    .filter((it) => it.successWith + it.failureWith >= minUsers)
    .map((it) => {
      const successWithout = successUsers - it.successWith, failureWithout = failureUsers - it.failureWith;
      const or = oddsRatio(it.successWith, successWithout, it.failureWith, failureWithout);
      return { ...it, successWithout, failureWithout, oddsRatio: or, correlation: (or >= 1 ? 'success' : 'failure') as 'success' | 'failure' };
    })
    .sort((a, b) => Math.abs(Math.log(b.oddsRatio)) - Math.abs(Math.log(a.oddsRatio)) || a.key.localeCompare(b.key))
    .slice(0, Math.min(q.limit ?? 30, 200));
  return { successUsers, failureUsers, items };
}
