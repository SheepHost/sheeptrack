import { FROM_EVENTS, num, pathSql, sql, whereSql, type Filters, type Run, type Scope } from '../analytics/sql/common.js';

export interface SelectorFrustration { selector: string; rageClicks: number; deadClicks: number; errorClicks: number }
export interface FrustrationRow { path: string; rageClicks: number; deadClicks: number; errorClicks: number; sessions: number; selectors: SelectorFrustration[] }

const total = (r: { rageClicks: number; deadClicks: number; errorClicks: number }) => r.rageClicks + r.deadClicks + r.errorClicks;
const NAMES = sql`e.name IN ('$rageclick', '$deadclick', '$errorclick')`;
const PATH = pathSql(sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`);

/**
 * Rage / dead / error clicks per page, with the most frustrating elements (FR-RPW-14).
 * shortcut: lives here because analytics/sql/events.ts `frustration` was off limits when `$errorclick` was added; fold it back there (and drop it from the EventStore contract) when convenient.
 */
export async function frustration(run: Run, s: Scope, f: Filters, limit: number): Promise<FrustrationRow[]> {
  const count = (name: string) => sql`(count(*) FILTER (WHERE e.name = ${name}::text))::int`;
  const rows = await run<{ path: string; selector: string | null; rage: number; dead: number; err: number }>(sql`
    SELECT ${PATH} AS path, e.props ->> 'selector' AS selector, ${count('$rageclick')} AS rage, ${count('$deadclick')} AS dead, ${count('$errorclick')} AS err
    FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [NAMES])} GROUP BY 1, 2`);
  const by = new Map<string, FrustrationRow>();
  for (const r of rows) {
    const p = by.get(r.path) ?? { path: r.path, rageClicks: 0, deadClicks: 0, errorClicks: 0, sessions: 0, selectors: [] };
    p.rageClicks += num(r.rage); p.deadClicks += num(r.dead); p.errorClicks += num(r.err);
    if (r.selector) p.selectors.push({ selector: r.selector, rageClicks: num(r.rage), deadClicks: num(r.dead), errorClicks: num(r.err) });
    by.set(r.path, p);
  }
  // Sessions per page cannot be summed over selectors: count them exactly.
  const exact = await run<{ path: string; sess: number }>(sql`
    SELECT ${PATH} AS path, count(DISTINCT e.session_id)::int AS sess FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [NAMES])} GROUP BY 1`);
  for (const r of exact) { const p = by.get(r.path); if (p) p.sessions = num(r.sess); }
  return [...by.values()]
    .map((p) => ({ ...p, selectors: p.selectors.sort((a, b) => total(b) - total(a)).slice(0, 5) }))
    .sort((a, b) => total(b) - total(a) || a.path.localeCompare(b.path))
    .slice(0, limit);
}
