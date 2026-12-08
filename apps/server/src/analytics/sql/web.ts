import { BUCKET_FMT, FROM_EVENTS, FROM_FACTS, MASK_BITS, UID, bucketIndexSql, bucketSql, factsApply, hostSql, join, num, pathSql, preferHash, raw, sql, whereSql, type Filters, type Fork, type Scope, type Sql, type Unit } from './common.js';
import { bucketLabels } from './trends.js';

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
  pages: Ranked[]; entryPages: Ranked[]; sources: Ranked[]; campaigns: Ranked[]; mediums: Ranked[]; terms: Ranked[]; contents: Ranked[]; countries: Ranked[]; browsers: Ranked[]; systems: Ranked[]; platforms: Ranked[];
}

const DIMS = ['pages', 'sources', 'campaigns', 'mediums', 'terms', 'contents', 'countries', 'browsers', 'systems', 'platforms'] as const;
type Dim = (typeof DIMS)[number];
/** Values kept per dimension (and entry pages): a list this long may have been cut. */
export const WEB_TOP = 10;
const TOP = WEB_TOP;

type Col = Dim | 'did' | 'session_id' | 'ts' | 'id' | 'uid' | 'sid';
const FACT_COL: Record<Dim, string> = { pages: 'path', sources: 'source', campaigns: 'campaign', mediums: 'medium', terms: 'term', contents: 'content', countries: 'country', browsers: 'browser', systems: 'os', platforms: 'platform' };
const prop = (k: string) => sql`NULLIF(e.props ->> ${k}::text, '')`;
/** The same values pageview_facts holds (st_pageview_fact), computed from raw events when a property filter rules the facts out. */
const RAW_COL: Record<Dim, Sql> = {
  pages: pathSql(sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`),
  sources: sql`COALESCE(${prop('utm_source')}, ${hostSql(sql`e.props ->> 'referrer'`)}, '(direct)')`,
  campaigns: prop('utm_campaign'), mediums: prop('utm_medium'), terms: prop('utm_term'), contents: prop('utm_content'), countries: prop('country'), browsers: prop('browser'), systems: prop('os'), platforms: prop('platform'),
};

const cohorts = (f: Filters) => !!(f.cohortIds?.length || f.excludeCohortIds?.length);

/** Page / screen views of the period, with the requested columns. Unified ids (uid, sid) and cohort filters need the identity join. */
function pv(s: Scope, f: Filters, cols: (Col | { name: string; expr: Sql })[]): Sql {
  const facts = factsApply(f);
  const named = cols.map((c) => (typeof c === 'string' ? c : c.name));
  const join_ = cohorts(f) || named.includes('uid') || named.includes('sid');
  const expr = (c: Col): Sql => {
    switch (c) {
      case 'did': return sql`e.distinct_id`;
      case 'session_id': return sql`e.session_id`;
      case 'ts': return sql`e.ts`;
      case 'id': return sql`e.id`;
      case 'uid': return UID;
      case 'sid': return sql`COALESCE(e.session_id, ${UID})`;
      default: return facts ? raw(`e.${FACT_COL[c]}`) : RAW_COL[c];
    }
  };
  const select = join(cols.map((c) => (typeof c === 'string' ? sql`${expr(c)} AS ${raw(c)}` : sql`${c.expr} AS ${raw(c.name)}`)), ', ');
  const from = facts ? (join_ ? FROM_FACTS : sql`pageview_facts e`) : (join_ ? FROM_EVENTS : sql`events e`);
  return sql`SELECT ${select} FROM ${from} WHERE ${whereSql(s, f, facts ? [] : [sql`e.name IN ('$pageview', '$screen')`], facts)}`;
}

/**
 * Per unified user, aggregates of the period's page views. The aggregates are computed per raw id first (a plain column the planner knows, so
 * the workers aggregate in parallel) and combined per unified id afterwards; with cohort filters the unified id is needed up front.
 */
function perUser(s: Scope, f: Filters, keys: { name: string; expr: Sql }[], aggs: { name: string; inner: Sql; outer: 'sum' | 'bit_or' }[], cols: (Col | { name: string; expr: Sql })[] = ['did']): Sql {
  const k = join([sql`uid`, ...keys.map((x) => raw(x.name))], ', ');
  if (cohorts(f)) {
    return sql`SELECT ${k}, ${join(aggs.map((a) => sql`${a.inner} AS ${raw(a.name)}`), ', ')}
      FROM (${pv(s, f, [...cols.filter((c) => c !== 'did'), 'uid', ...keys])}) x GROUP BY ${k}`;
  }
  const kk = join([sql`did`, ...keys.map((x) => raw(x.name))], ', ');
  return sql`SELECT COALESCE(il.distinct_id, g.did) AS uid, ${join([...keys.map((x) => sql`g.${raw(x.name)}`), ...aggs.map((a) => sql`${raw(a.outer)}(g.${raw(a.name)}) AS ${raw(a.name)}`)], ', ')}
    FROM (SELECT ${kk}, ${join(aggs.map((a) => sql`${a.inner} AS ${raw(a.name)}`), ', ')} FROM (${pv(s, f, [...cols, ...keys])}) x GROUP BY ${kk}) g
    LEFT JOIN identity_links il ON il.project_id = ${s.projectId}::uuid AND il.anonymous_id = g.did
    GROUP BY COALESCE(il.distinct_id, g.did)${keys.length ? sql`, ${join(keys.map((x) => sql`g.${raw(x.name)}`), ', ')}` : sql``}`;
}

/**
 * Cookie-less web analytics (FR-ANA-07): everything comes from $pageview / $screen events (pageview_facts when no property filter applies).
 * The independent figures run concurrently, each as one or two hash passes; the top values per dimension are ranked on page views first,
 * and only then are their distinct visitors counted, all dimensions at once, as one bit mask per user.
 */
export async function web(fork: Fork, s: Scope, q: WebSpec): Promise<WebResult> {
  const f = q.filters;
  const unit = q.interval ?? 'day';
  const bucket = { name: 'b', expr: bucketSql(unit, s.tz) };

  const sessions = fork(async (run) => {
    await preferHash(run);
    // Durations of the sessions holding the filtered page views only (environment, version, properties, cohorts apply to them too).
    const [t] = await run<{ sessions: number; single: number; dur: number | null }>(sql`
      WITH z AS MATERIALIZED (SELECT session_id, count(*) AS n FROM (${pv(s, f, ['session_id'])}) x WHERE session_id IS NOT NULL GROUP BY session_id)
      SELECT (SELECT count(*) FROM z)::int AS sessions, (SELECT count(*) FROM z WHERE n = 1)::int AS single,
        (SELECT (avg(se.duration_ms) / 1000.0)::float8 FROM sessions se JOIN z ON z.session_id = se.id
         WHERE se.project_id = ${s.projectId}::uuid AND se.started_at >= ${f.from.toISOString()}::timestamptz AND se.started_at < ${f.to.toISOString()}::timestamptz) AS dur`);
    return { sessions: num(t.sessions), single: num(t.single), dur: t.dur === null ? null : Number(t.dur) };
  });

  const series = fork(async (run) => {
    await preferHash(run);
    const labels = await bucketLabels(run, s, f, unit);
    if (labels.length > 0 && labels.length <= MASK_BITS) {
      // Few buckets: page views per bucket are a plain count, and a user's active buckets are one bit mask (see MASK_BITS).
      const idx = { name: 'idx', expr: bucketIndexSql(unit, s.tz, labels[0]) };
      const [counts, [vis]] = await Promise.all([
        run<{ idx: number; pv: number }>(sql`SELECT idx, count(*)::int AS pv FROM (${pv(s, f, [idx])}) x GROUP BY idx ORDER BY idx`),
        run<Record<string, number>>(sql`
          SELECT ${join(labels.map((_, i) => sql`(count(*) FILTER (WHERE m & ${1n << BigInt(i)}::bigint <> 0))::int AS ${raw(`c${i}`)}`), ', ')}
          FROM (${perUser(s, f, [], [{ name: 'm', inner: sql`bit_or(1::bigint << idx)`, outer: 'bit_or' }], ['did', idx])}) u`),
      ]);
      return counts.map((r) => ({ b: labels[num(r.idx)], pv: num(r.pv), vis: num(vis[`c${num(r.idx)}`]) }));
    }
    return run<{ b: string; pv: number; vis: number }>(sql`
      SELECT to_char(b, ${BUCKET_FMT}) AS b, sum(c)::int AS pv, count(*)::int AS vis FROM (${perUser(s, f, [bucket], [{ name: 'c', inner: sql`count(*)`, outer: 'sum' }])}) u GROUP BY b ORDER BY b`);
  });

  const entries = fork((run) => run<{ value: string; pv: number; vis: number }>(sql`
    SELECT pages AS value, count(*)::int AS pv, count(DISTINCT uid)::int AS vis FROM (
      SELECT DISTINCT ON (sid COLLATE "C") sid, pages, uid FROM (${pv(s, f, ['sid', 'uid', 'ts', 'id', 'pages'])}) x ORDER BY sid COLLATE "C", ts, id) b
    GROUP BY pages ORDER BY pv DESC, pages LIMIT ${TOP}::int`));

  const dims = fork(async (run) => {
    await preferHash(run);
    const tops = await run<{ dim: Dim; v: string; pv: number }>(join(DIMS.map((d) => sql`
      SELECT ${d}::text AS dim, v, pv FROM (
        SELECT ${raw(d)} AS v, count(*)::int AS pv FROM (${pv(s, f, [d])}) x WHERE ${raw(d)} IS NOT NULL GROUP BY ${raw(d)} ORDER BY pv DESC, v LIMIT ${TOP}::int) t`), ' UNION ALL '));
    const values = Object.fromEntries(DIMS.map((d) => [d, tops.filter((t) => t.dim === d).map((t) => t.v)])) as Record<Dim, string[]>;
    const live = DIMS.filter((d) => values[d].length);
    // bit i of a dimension's mask = the user saw its i-th top value
    const mask = (d: Dim) => sql`COALESCE(1 << (array_position(${values[d]}::text[], ${raw(d)}) - 1), 0)`;
    const aggs = [{ name: 'pv', inner: sql`count(*)`, outer: 'sum' as const }, ...live.map((d) => ({ name: `m_${d}`, inner: sql`bit_or(${mask(d)})::int`, outer: 'bit_or' as const }))];
    const bits = live.flatMap((d) => values[d].map((_, i) => sql`(count(*) FILTER (WHERE ${raw(`m_${d}`)} & ${1 << i}::int <> 0))::int AS ${raw(`${d}_${i}`)}`));
    const [t] = await run<Record<string, number>>(sql`
      SELECT count(*)::int AS visitors, COALESCE(sum(pv), 0)::int AS pv${bits.length ? sql`, ${join(bits, ', ')}` : sql``}
      FROM (${perUser(s, f, [], aggs, ['did', ...live])}) u`);
    return { tops, values, t };
  });

  const [se, series_, en, di] = await Promise.all([sessions, series, entries, dims]);
  const ranked = (d: Dim): Ranked[] => di.tops.filter((r) => r.dim === d)
    .map((r) => ({ value: r.v, pageviews: num(r.pv), visitors: num(di.t[`${d}_${di.values[d].indexOf(r.v)}`]) }))
    .sort((a, b) => b.pageviews - a.pageviews || a.value.localeCompare(b.value));
  return {
    pageviews: num(di.t.pv), visitors: num(di.t.visitors), sessions: se.sessions,
    avgSessionSeconds: se.dur, bounceRate: se.sessions ? se.single / se.sessions : null,
    series: series_.map((r) => ({ bucket: r.b, pageviews: num(r.pv), visitors: num(r.vis) })),
    pages: ranked('pages'), entryPages: en.map((r) => ({ value: r.value, pageviews: num(r.pv), visitors: num(r.vis) })),
    sources: ranked('sources'), campaigns: ranked('campaigns'), mediums: ranked('mediums'), terms: ranked('terms'), contents: ranked('contents'), countries: ranked('countries'), browsers: ranked('browsers'), systems: ranked('systems'), platforms: ranked('platforms'),
  };
}
