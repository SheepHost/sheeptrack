import { FROM_EVENTS, UID, hostSql, num, sql, whereSql, type Filters, type Run, type Scope, type Sql } from './common.js';


export interface AttributionSpec {
  filters: Filters;
  conversionEvent: string;
  dimension: 'source' | 'medium' | 'campaign' | 'source_medium_campaign';
  /** How far before a conversion a touch still counts (days, default 30). */
  lookbackDays?: number;
}
export interface AttributionRow { label: string; firstTouch: number; lastTouch: number }
export interface AttributionResult { conversions: number; rows: AttributionRow[] }

/**
 * First / last contact attribution (FR-ADV-09). A touch is an event carrying utm_source or an external referrer;
 * each conversion event is credited to the user's first and latest touch up to that moment. No touch → "(direct)".
 */
export async function attribution(run: Run, s: Scope, q: AttributionSpec): Promise<AttributionResult> {
  const f = q.filters;
  const lookback = q.lookbackDays ?? 30;
  const rows = await run<{ first_l: string; last_l: string; n: number }>(sql`
    WITH ev AS (
      SELECT ${UID} AS uid, e.ts, e.name,
             NULLIF(e.props ->> 'utm_source', '') AS usrc, NULLIF(e.props ->> 'utm_medium', '') AS med, NULLIF(e.props ->> 'utm_campaign', '') AS cmp,
             ${hostSql(sql`e.props ->> 'referrer'`)} AS rhost, ${hostSql(sql`e.props ->> 'url'`)} AS uhost
      FROM ${FROM_EVENTS}
      WHERE ${whereSql(s, { ...f, from: new Date(f.from.getTime() - lookback * 86400_000) }, [])}
        AND (e.name = ${q.conversionEvent}::text OR e.props ->> 'utm_source' IS NOT NULL OR e.props ->> 'referrer' IS NOT NULL)
    ), t AS (
      SELECT uid, ts, name, usrc, med, cmp,
             (usrc IS NOT NULL OR (rhost IS NOT NULL AND rhost IS DISTINCT FROM uhost)) AS touch,
             COALESCE(usrc, rhost) AS src
      FROM ev
    ), w AS (
      SELECT uid, ts, name = ${q.conversionEvent}::text AS conv,
             array_agg(${dimSql(q.dimension)}) FILTER (WHERE touch) OVER (PARTITION BY uid ORDER BY ts, touch DESC ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS touches
      FROM t
    )
    SELECT COALESCE(touches[1], '(direct)') AS first_l, COALESCE(touches[cardinality(touches)], '(direct)') AS last_l, count(*)::int AS n
    FROM w WHERE conv AND ts >= ${f.from.toISOString()}::timestamptz GROUP BY 1, 2`);
  const by = new Map<string, AttributionRow>();
  let conversions = 0;
  for (const r of rows) {
    const n = num(r.n);
    conversions += n;
    const a = by.get(r.first_l) ?? { label: r.first_l, firstTouch: 0, lastTouch: 0 };
    a.firstTouch += n; by.set(r.first_l, a);
    const b = by.get(r.last_l) ?? { label: r.last_l, firstTouch: 0, lastTouch: 0 };
    b.lastTouch += n; by.set(r.last_l, b);
  }
  return { conversions, rows: [...by.values()].sort((x, y) => y.lastTouch + y.firstTouch - x.lastTouch - x.firstTouch || x.label.localeCompare(y.label)) };
}

function dimSql(d: AttributionSpec['dimension']): Sql {
  switch (d) {
    case 'medium': return sql`COALESCE(med, '(none)')`;
    case 'campaign': return sql`COALESCE(cmp, '(none)')`;
    case 'source_medium_campaign': return sql`COALESCE(src, '(none)') || ' / ' || COALESCE(med, '(none)') || ' / ' || COALESCE(cmp, '(none)')`;
    default: return sql`COALESCE(src, '(none)')`;
  }
}
