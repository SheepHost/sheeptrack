import { FROM_EVENTS, UID, num, sql, whereSql, type Filters, type Run, type Scope, type Sql } from './common.js';
import { REVENUE_COLS, amountSql, currencySql, ownHosts, rawIdsSql, toRevenue, touchSql, type Revenue, type RevenueRow, type RevenueSpec } from './revenue.js';

export interface AttributionSpec {
  filters: Filters;
  conversionEvent: string;
  dimension: 'source' | 'medium' | 'campaign' | 'source_medium_campaign';
  /** How far before a conversion a touch still counts (days, default 30). */
  lookbackDays?: number;
  /** The project's revenue setting: each row then carries the buyers and the revenue of the purchases of the period. */
  revenue?: RevenueSpec;
}
export interface AttributionRow {
  label: string; firstTouch: number; lastTouch: number;
  /** Purchases of the period (whatever the conversion event), each credited to its buyer's first and last touch. Absent when revenue is not set up. */
  revenue?: { first: Revenue; last: Revenue };
}
export interface AttributionResult { conversions: number; rows: AttributionRow[] }

/**
 * First / last contact attribution (FR-ADV-09). A touch is an event carrying utm_source or an external referrer (not a page of the site, see ownHosts);
 * each conversion event is credited to the user's first and latest touch in the `lookbackDays` before it. No touch → "(direct)".
 * The global filters select the conversions only: the touches that led to them are any of the user's events.
 */
export async function attribution(run: Run, s: Scope, q: AttributionSpec): Promise<AttributionResult> {
  const lookback = q.lookbackDays ?? 30, r = q.revenue;
  const own = await ownHosts(run, s, q.filters);
  const label = sql`${dimSql(q.dimension)} AS l`;
  // Conversions and purchases go through the same lookups; an event that is both is read once.
  const c = r
    ? sql`SELECT * FROM (SELECT ${UID} AS uid, e.ts, e.name = ${q.conversionEvent}::text AS conv,
        CASE WHEN e.name = ${r.event}::text THEN ${amountSql(r.amountProperty)} END AS amount, ${currencySql(r)} AS cur
        FROM ${FROM_EVENTS} WHERE ${whereSql(s, q.filters, [sql`e.name = ANY(${[...new Set([q.conversionEvent, r.event])]}::text[])`])}) x WHERE conv OR amount IS NOT NULL`
    : sql`SELECT ${UID} AS uid, e.ts, true AS conv FROM ${FROM_EVENTS} WHERE ${whereSql(s, q.filters, [sql`e.name = ${q.conversionEvent}::text`])}`;
  const bought = (col: Sql, kind: string) => sql`
    UNION ALL SELECT ${kind}::text, l, NULL, 0, cur, amount, buyers, purchases FROM (
      SELECT ${col} AS l, ${REVENUE_COLS} FROM credited WHERE amount IS NOT NULL GROUP BY GROUPING SETS ((${col}), (${col}, cur))) b`;
  const rows = await run<RevenueRow & { kind: 'n' | 'first' | 'last'; first_l: string; last_l: string; n: number }>(sql`
    WITH c AS MATERIALIZED (${c}),
    credited AS MATERIALIZED (
      SELECT c.uid, c.conv, ${r ? sql`c.amount, c.cur,` : sql``} COALESCE(ft.l, '(direct)') AS first_l, COALESCE(lt.l, '(direct)') AS last_l
      FROM c ${rawIdsSql(s)} ${touchSql(s, own, lookback, 'ASC', label, 'ft')} ${touchSql(s, own, lookback, 'DESC', label, 'lt')})
    SELECT 'n' AS kind, first_l, last_l, count(*)::int AS n, NULL::text AS cur, NULL::float8 AS amount, 0 AS buyers, 0 AS purchases
    FROM credited WHERE conv GROUP BY first_l, last_l${r ? sql`${bought(sql`first_l`, 'first')}${bought(sql`last_l`, 'last')}` : sql``}`);
  const by = new Map<string, AttributionRow>();
  const at = (label: string): AttributionRow => { let x = by.get(label); if (!x) by.set(label, x = { label, firstTouch: 0, lastTouch: 0 }); return x; };
  const money = { first: new Map<string, RevenueRow[]>(), last: new Map<string, RevenueRow[]>() };
  let conversions = 0;
  for (const x of rows) {
    if (x.kind !== 'n') { at(x.first_l); const m = money[x.kind]; m.set(x.first_l, [...(m.get(x.first_l) ?? []), x]); continue; }
    const n = num(x.n);
    conversions += n;
    at(x.first_l).firstTouch += n;
    at(x.last_l).lastTouch += n;
  }
  if (r) for (const x of by.values()) x.revenue = { first: toRevenue(money.first.get(x.label) ?? [], r), last: toRevenue(money.last.get(x.label) ?? [], r) };
  const bought_ = (x: AttributionRow) => (x.revenue ? x.revenue.first.purchases + x.revenue.last.purchases : 0);
  return { conversions, rows: [...by.values()].sort((x, y) => y.lastTouch + y.firstTouch - x.lastTouch - x.firstTouch || bought_(y) - bought_(x) || x.label.localeCompare(y.label)) };
}

function dimSql(d: AttributionSpec['dimension']): Sql {
  switch (d) {
    case 'medium': return sql`COALESCE(med, '(none)')`;
    case 'campaign': return sql`COALESCE(cmp, '(none)')`;
    case 'source_medium_campaign': return sql`COALESCE(src, '(none)') || ' / ' || COALESCE(med, '(none)') || ' / ' || COALESCE(cmp, '(none)')`;
    default: return sql`COALESCE(src, '(none)')`;
  }
}
