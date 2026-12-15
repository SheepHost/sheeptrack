import { FROM_EVENTS, FROM_FACTS, UID, factsApply, globToRegex, num, pathSql, preferHash, sql, whereSql, type Filters, type Fork, type Scope, type Sql } from './common.js';

export interface PathsSpec {
  filters: Filters;
  /** Only sessions that visit this path (glob), the flow starts at their first visit. */
  startPath?: string;
  /** Only sessions that reach this path (glob), the flow stops at their first visit. */
  endPath?: string;
  /** Number of steps (columns) of the flow. */
  steps?: number;
  /** Max rows per list / links per step. */
  limit?: number;
  /** URL grouping: "/products/*" turns /products/42 into "/products/*". */
  groupPatterns?: string[];
  /** Screen names (mobile) count as pages too. */
  events?: string[];
}
export interface PathsResult {
  sessions: number;
  entries: { path: string; sessions: number }[];
  exits: { path: string; sessions: number }[];
  transitions: { source: string; target: string; sessions: number }[];
  /** Sankey: nodes are (step, path), links go from step k to step k+1. */
  nodes: { id: string; step: number; path: string; sessions: number }[];
  links: { source: string; target: string; value: number }[];
}

/**
 * What the statement returns, already cut: one `total` row (sessions), the top entries, exits and transitions, the top links of each step and
 * the nodes those links touch. `pos` is the step for links and nodes, 0 otherwise; `nxt` is the target of a link or transition.
 */
export type PathsRow = { kind: 'total' | 'entry' | 'exit' | 'transition' | 'link' | 'node'; pos: number; path: string; nxt: string | null; n: number };

/** Rows per list when `limit` is not given, and the most it can be. */
export const PATHS_DEFAULT_LIMIT = 20;
export const PATHS_MAX_LIMIT = 200;

export const pathsSteps = (q: PathsSpec): number => Math.max(1, Math.min(q.steps ?? 5, 10));
export const pathsLimit = (q: PathsSpec): number => Math.max(1, Math.min(q.limit ?? PATHS_DEFAULT_LIMIT, PATHS_MAX_LIMIT));

/**
 * One statement does the whole analysis, cuts included, so the answer never holds more than about `limit * (steps + 3)` rows whatever the
 * number of distinct pages: the counts are added up and ranked in PostgreSQL, not in JS.
 *
 * It runs on one connection. The scan and the sort by session run in parallel workers; the window pass that follows each session runs in
 * the leader. It used to run on four connections at once (one hash shard of the sessions each, added up in JS), which brought every
 * (step, path, next page) group into memory: a path's sessions are spread over every shard, so a cut per shard would have been wrong.
 * PostgreSQL does not run window functions in parallel workers, so one statement cannot keep that split.
 */
export async function paths(fork: Fork, s: Scope, q: PathsSpec): Promise<PathsResult> {
  const steps = pathsSteps(q);
  const limit = pathsLimit(q);
  const rows = await fork(async (run) => {
    await preferHash(run);
    return run<PathsRow>(pathsSql(s, q, steps, limit));
  });
  return assemblePaths(rows.map((r) => ({ ...r, pos: num(r.pos), n: num(r.n) })));
}

function pathsSql(s: Scope, q: PathsSpec, steps: number, limit: number): Sql {
  const names = q.events?.length ? q.events : ['$pageview', '$screen'];
  // The first matching pattern wins: the CASEs nest outward, so fold from the last pattern to put the first one outermost (tested first).
  const grouped = (q.groupPatterns ?? []).slice(0, 50).reverse().reduce(
    (acc, pat) => sql`CASE WHEN p0 ~ ${globToRegex(pat)}::text THEN ${pat}::text ELSE ${acc} END`, sql`p0`);
  const startRe = q.startPath ? globToRegex(q.startPath) : null;
  const endRe = q.endPath ? globToRegex(q.endPath) : null;
  // Page / screen views come from pageview_facts (path already extracted) unless the query needs raw events (other event names, property filters).
  const facts = !q.events?.length && factsApply(q.filters);
  const sidExpr = sql`COALESCE(e.session_id, ${UID})`;
  const source = facts
    ? sql`SELECT ${sidExpr} AS sid, e.ts, e.id, e.path AS p0 FROM ${FROM_FACTS} WHERE ${whereSql(s, q.filters, [], true)}`
    : sql`SELECT sid, ts, id, ${pathSql(sql`u`)} AS p0 FROM (
        SELECT ${sidExpr} AS sid, e.ts, e.id, COALESCE(e.props ->> 'url', e.props ->> 'screen', '') AS u
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, q.filters, [sql`e.name = ANY(${names}::text[])`])}) z`;
  // A "run" is a stretch of consecutive views of the same path (reloads collapse). One window pass numbers the runs and gives each its next
  // run's path; only the last view of a run is kept, so everything after is plain filtering. "C" collation: the session id is only grouped, never ordered for display.
  // `path` closes the window order although (ts, id) is already unique (primary key): as a sort key it is computed by the parallel workers
  // before the sort, instead of by the leader for every view after it (URL parsing and grouping patterns, the costly part on raw events).
  const startCut = startRe ? sql`,
    r1 AS (
      SELECT sid, pos - sp + 1 AS pos, path, nxt FROM (
        SELECT *, min(pos) FILTER (WHERE path ~ ${startRe}::text) OVER (PARTITION BY sid COLLATE "C") AS sp FROM runs) x
      WHERE sp IS NOT NULL AND pos >= sp)` : sql`, r1 AS (SELECT * FROM runs)`;
  const endCut = endRe ? sql`,
    seq AS (
      SELECT sid, path, pos, CASE WHEN pos = ep THEN NULL ELSE nxt END AS nxt FROM (
        SELECT *, min(pos) FILTER (WHERE path ~ ${endRe}::text) OVER (PARTITION BY sid COLLATE "C") AS ep FROM r1) x
      WHERE ep IS NOT NULL AND pos <= ep)` : sql`, seq AS (SELECT * FROM r1)`;
  // agg: sessions per (step, path, next page). Past the last step only exits count, at any depth: they all fold into step steps + 1, so the
  // number of groups does not grow with long sessions. Every list is then cut from agg; ties on the count are ordered by name (byte order),
  // so the same data always gives the same lists. `sessions` and node counts are read from agg, never from the cut lists.
  return sql`
    WITH rawp AS (${source}), pg AS (SELECT sid, ts, id, ${grouped} AS path FROM rawp),
    runs AS (
      SELECT sid, path, nxt, pos FROM (
        SELECT sid, path, nxt, prev, count(*) FILTER (WHERE prev IS DISTINCT FROM path) OVER (PARTITION BY sid COLLATE "C" ORDER BY ts, id, path ROWS UNBOUNDED PRECEDING) AS pos FROM (
          SELECT sid, ts, id, path, lag(path) OVER w AS prev, lead(path) OVER w AS nxt FROM pg
          WINDOW w AS (PARTITION BY sid COLLATE "C" ORDER BY ts, id, path)) a) b
      WHERE nxt IS DISTINCT FROM path)
    ${startCut}${endCut},
    agg AS MATERIALIZED (
      SELECT LEAST(pos, ${steps + 1}::int)::int AS pos, path, nxt, count(*)::int AS n FROM seq
      WHERE pos <= ${steps}::int OR nxt IS NULL GROUP BY 1, path, nxt),
    lk AS MATERIALIZED (
      SELECT pos, path, nxt, n FROM (
        SELECT *, row_number() OVER (PARTITION BY pos ORDER BY n DESC, path COLLATE "C", nxt COLLATE "C") AS rk FROM agg WHERE nxt IS NOT NULL AND pos < ${steps}::int) x
      WHERE rk <= ${limit}::int)
    (SELECT 'total'::text AS kind, 0 AS pos, ''::text AS path, NULL::text AS nxt, COALESCE(sum(n), 0)::int AS n FROM agg WHERE pos = 1)
    UNION ALL (SELECT 'entry', 1, path, NULL, sum(n)::int AS c FROM agg WHERE pos = 1 GROUP BY path ORDER BY c DESC, path COLLATE "C" LIMIT ${limit}::int)
    UNION ALL (SELECT 'exit', 0, path, NULL, sum(n)::int AS c FROM agg WHERE nxt IS NULL GROUP BY path ORDER BY c DESC, path COLLATE "C" LIMIT ${limit}::int)
    UNION ALL (SELECT 'transition', 0, path, nxt, sum(n)::int AS c FROM agg WHERE nxt IS NOT NULL AND pos < ${steps}::int GROUP BY path, nxt
               ORDER BY c DESC, path COLLATE "C", nxt COLLATE "C" LIMIT ${limit}::int)
    UNION ALL (SELECT 'link', pos, path, nxt, n FROM lk)
    UNION ALL (SELECT 'node', pos, path, NULL, sum(n)::int FROM agg
               WHERE pos <= ${steps}::int AND (pos, path) IN (SELECT pos, path FROM lk UNION SELECT pos + 1, nxt FROM lk) GROUP BY pos, path)`;
}

/**
 * Builds the answer from the rows the statement kept. Nothing is cut here any more; this only orders the lists for display (count, then name)
 * and turns (step, path) pairs into Sankey ids.
 */
export function assemblePaths(rows: PathsRow[]): PathsResult {
  const byCount = <T extends { n: number }>(xs: T[], key: (x: T) => string) => xs.sort((a, b) => b.n - a.n || key(a).localeCompare(key(b)));
  const of = (k: PathsRow['kind']) => rows.filter((r) => r.kind === k);
  const id = (pos: number, path: string) => `${pos}:${path}`;
  const links = of('link').sort((a, b) => a.pos - b.pos || b.n - a.n || `${a.path}\u0000${a.nxt}`.localeCompare(`${b.path}\u0000${b.nxt}`));
  const nodes = of('node').sort((a, b) => a.pos - b.pos || b.n - a.n || a.path.localeCompare(b.path));
  return {
    sessions: of('total').reduce((a, r) => a + r.n, 0),
    entries: byCount(of('entry'), (r) => r.path).map((r) => ({ path: r.path, sessions: r.n })),
    exits: byCount(of('exit'), (r) => r.path).map((r) => ({ path: r.path, sessions: r.n })),
    transitions: byCount(of('transition'), (r) => `${r.path}\u0000${r.nxt}`).map((r) => ({ source: r.path, target: r.nxt ?? '', sessions: r.n })),
    nodes: nodes.map((r) => ({ id: id(r.pos, r.path), step: r.pos, path: r.path, sessions: r.n })),
    links: links.map((r) => ({ source: id(r.pos, r.path), target: id(r.pos + 1, r.nxt ?? ''), value: r.n })),
  };
}
