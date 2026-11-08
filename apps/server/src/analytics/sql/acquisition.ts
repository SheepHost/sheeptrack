import { FROM_EVENTS, UID, hostSql, num, raw, sql, whereSql, type Filters, type Run, type Scope, type Sql } from './common.js';

const ASC = raw('ASC'), DESC = raw('DESC');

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
 * each conversion event is credited to the user's first and latest touch in the `lookbackDays` before it. No touch → "(direct)".
 * The global filters select the conversions only: the touches that led to them are any of the user's events.
 */
export async function attribution(run: Run, s: Scope, q: AttributionSpec): Promise<AttributionResult> {
  const lookback = q.lookbackDays ?? 30;
  // One indexed lookup per conversion (events by project, distinct_id, ts) on the raw ids of its user: no per-user window over the whole history.
  const touch = (dir: Sql) => sql`LEFT JOIN LATERAL (
      SELECT ${dimSql(q.dimension)} AS l FROM (
        SELECT e.ts, NULLIF(e.props ->> 'utm_source', '') AS usrc, NULLIF(e.props ->> 'utm_medium', '') AS med, NULLIF(e.props ->> 'utm_campaign', '') AS cmp,
               ${hostSql(sql`e.props ->> 'referrer'`)} AS rhost, ${hostSql(sql`e.props ->> 'url'`)} AS uhost
        FROM events e
        WHERE e.project_id = ${s.projectId}::uuid AND e.distinct_id = ANY(u.ids)
          AND e.ts >= c.ts - ${lookback}::int * interval '1 day' AND e.ts <= c.ts
          AND (e.props ->> 'utm_source' IS NOT NULL OR e.props ->> 'referrer' IS NOT NULL)) t0,
        LATERAL (SELECT COALESCE(t0.usrc, t0.rhost) AS src) x
      WHERE t0.usrc IS NOT NULL OR (t0.rhost IS NOT NULL AND t0.rhost IS DISTINCT FROM t0.uhost)
      ORDER BY t0.ts ${dir} LIMIT 1) ${raw(dir === ASC ? 'ft' : 'lt')} ON true`;
  const rows = await run<{ first_l: string; last_l: string; n: number }>(sql`
    WITH c AS MATERIALIZED (
      SELECT ${UID} AS uid, e.ts FROM ${FROM_EVENTS} WHERE ${whereSql(s, q.filters, [sql`e.name = ${q.conversionEvent}::text`])}
    ), u AS (
      -- raw ids whose events count as this unified user: itself and the anonymous ids merged into it
      SELECT uid, uid || ARRAY(SELECT l.anonymous_id FROM identity_links l WHERE l.project_id = ${s.projectId}::uuid AND l.distinct_id = cu.uid) AS ids
      FROM (SELECT DISTINCT uid FROM c) cu
    )
    SELECT COALESCE(ft.l, '(direct)') AS first_l, COALESCE(lt.l, '(direct)') AS last_l, count(*)::int AS n
    FROM c JOIN u ON u.uid = c.uid ${touch(ASC)} ${touch(DESC)}
    GROUP BY 1, 2`);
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
