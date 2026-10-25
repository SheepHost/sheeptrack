import { BUCKET_FMT, FROM_EVENTS, UID, bucketSql, hostSql, join, num, raw, pathSql, sql, whereSql, type Filters, type Run, type Scope, type Sql, type Unit } from './common.js';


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

export interface WebSpec { filters: Filters; interval?: Unit }
export interface Ranked { value: string; pageviews: number; visitors: number }
export interface WebResult {
  pageviews: number;
  visitors: number;
  sessions: number;
  /** Average session duration in seconds (sessions started in the period). */
  avgSessionSeconds: number | null;
  /** Share of sessions with a single page view. */
  bounceRate: number | null;
  series: { bucket: string; pageviews: number; visitors: number }[];
  pages: Ranked[]; entryPages: Ranked[]; sources: Ranked[]; campaigns: Ranked[]; countries: Ranked[]; browsers: Ranked[]; systems: Ranked[]; platforms: Ranked[];
}

/** Cookie-less web analytics (FR-ANA-07): everything comes from $pageview events and their properties. */
export async function web(run: Run, s: Scope, q: WebSpec): Promise<WebResult> {
  const f = q.filters;
  const unit = q.interval ?? 'day';
  const rawUrl = sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`;
  // One scan of the page views into a temp table; every figure below reads it instead of re-scanning events.
  await run(sql`
    CREATE TEMP TABLE pv ON COMMIT DROP AS
    SELECT uid, sid, session_id, ts, b, ${pathSql(sql`u`)} AS pages,
           COALESCE(usrc, ${hostSql(sql`ref`)}, '(direct)') AS sources, campaigns, countries, browsers, systems, platforms
    FROM (
      SELECT ${UID} AS uid, COALESCE(e.session_id, ${UID}) AS sid, e.session_id, e.ts, ${bucketSql(unit, s.tz)} AS b,
             ${rawUrl} AS u, e.props ->> 'referrer' AS ref, NULLIF(e.props ->> 'utm_source', '') AS usrc,
             NULLIF(e.props ->> 'utm_campaign', '') AS campaigns, NULLIF(e.props ->> 'country', '') AS countries,
             NULLIF(e.props ->> 'browser', '') AS browsers, NULLIF(e.props ->> 'os', '') AS systems, NULLIF(e.props ->> 'platform', '') AS platforms
      FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [sql`e.name IN ('$pageview', '$screen')`])}) x`);
  const dims = ['pages', 'sources', 'campaigns', 'countries', 'browsers', 'systems', 'platforms'];
  const top = dims.map((name) => sql`
    SELECT ${name}::text AS dim, v AS value, pv, vis FROM (
      SELECT v, sum(c)::int AS pv, count(*)::int AS vis, row_number() OVER (ORDER BY sum(c) DESC, v) AS rn
      FROM (SELECT ${raw(name)} AS v, uid, count(*) AS c FROM pv WHERE ${raw(name)} IS NOT NULL GROUP BY 1, 2) x GROUP BY v) y WHERE rn <= 10`);
  const [totals, series, ranks, entries] = [
    await run<{ pv: number; vis: number; sessions: number; dur: number | null; bounce: number | null }>(sql`
      SELECT (SELECT count(*) FROM pv)::int AS pv, (SELECT count(DISTINCT uid) FROM pv)::int AS vis,
             (SELECT count(DISTINCT session_id) FROM pv)::int AS sessions,
             (SELECT avg(duration_ms) / 1000.0 FROM sessions WHERE project_id = ${s.projectId}::uuid AND started_at >= ${f.from.toISOString()}::timestamptz AND started_at < ${f.to.toISOString()}::timestamptz)::float8 AS dur,
             (SELECT (count(*) FILTER (WHERE n = 1))::float8 / NULLIF(count(*), 0) FROM (SELECT count(*) AS n FROM pv WHERE session_id IS NOT NULL GROUP BY session_id) z) AS bounce`),
    await run<{ b: string; pv: number; vis: number }>(sql`
      SELECT to_char(b, ${BUCKET_FMT}) AS b, count(*)::int AS pv, count(DISTINCT uid)::int AS vis FROM pv GROUP BY b ORDER BY b`),
    await run<{ dim: string; value: string; pv: number; vis: number }>(join(top, ' UNION ALL ')),
    await run<{ value: string; pv: number; vis: number }>(sql`
      SELECT pages AS value, count(*)::int AS pv, count(DISTINCT uid)::int AS vis FROM (
        SELECT DISTINCT ON (sid) sid, pages, uid FROM pv ORDER BY sid, ts) b
      GROUP BY pages ORDER BY pv DESC, pages LIMIT 10`),
  ];
  const t = totals[0];
  const ranked = (dim: string): Ranked[] => ranks.filter((r) => r.dim === dim).sort((a, b) => num(b.pv) - num(a.pv) || a.value.localeCompare(b.value)).map((r) => ({ value: r.value, pageviews: num(r.pv), visitors: num(r.vis) }));
  return {
    pageviews: num(t.pv), visitors: num(t.vis), sessions: num(t.sessions),
    avgSessionSeconds: t.dur === null ? null : Number(t.dur), bounceRate: t.bounce === null ? null : Number(t.bounce),
    series: series.map((r) => ({ bucket: r.b, pageviews: num(r.pv), visitors: num(r.vis) })),
    pages: ranked('pages'), entryPages: entries.map((r) => ({ value: r.value, pageviews: num(r.pv), visitors: num(r.vis) })),
    sources: ranked('sources'), campaigns: ranked('campaigns'), countries: ranked('countries'), browsers: ranked('browsers'), systems: ranked('systems'), platforms: ranked('platforms'),
  };
}
