import { FROM_EVENTS, FROM_FACTS, UID, factsApply, globToRegex, inShard, num, pathSql, preferHash, shards, sql, whereSql, type Filters, type Fork, type Scope } from './common.js';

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

type Row = { kind: 'node' | 'entry' | 'exit' | 'link'; pos: number; path: string; nxt: string | null; n: number };
type Detail = { pos: number; path: string; nxt: string | null; n: number };

/** Rows per list when `limit` is not given, and the most it can be. */
export const PATHS_DEFAULT_LIMIT = 20;
export const PATHS_MAX_LIMIT = 200;

export async function paths(fork: Fork, s: Scope, q: PathsSpec): Promise<PathsResult> {
  const steps = Math.min(q.steps ?? 5, 10);
  const limit = Math.min(q.limit ?? PATHS_DEFAULT_LIMIT, PATHS_MAX_LIMIT);
  const names = q.events?.length ? q.events : ['$pageview', '$screen'];
  // The first matching pattern wins: the CASEs nest outward, so fold from the last pattern to put the first one outermost (tested first).
  const grouped = (q.groupPatterns ?? []).slice(0, 50).reverse().reduce(
    (acc, pat) => sql`CASE WHEN p0 ~ ${globToRegex(pat)}::text THEN ${pat}::text ELSE ${acc} END`, sql`p0`);
  const startRe = q.startPath ? globToRegex(q.startPath) : null;
  const endRe = q.endPath ? globToRegex(q.endPath) : null;
  // Page / screen views come from pageview_facts (path already extracted) unless the query needs raw events (other event names, property filters).
  const facts = !q.events?.length && factsApply(q.filters);
  const sidExpr = sql`COALESCE(e.session_id, ${UID})`;
  const sourceFor = (shard: number) => facts
    ? sql`SELECT ${sidExpr} AS sid, e.ts, e.id, e.path AS p0 FROM ${FROM_FACTS} WHERE ${whereSql(s, q.filters, [inShard(sidExpr, shard)], true)}`
    : sql`SELECT sid, ts, id, ${pathSql(sql`u`)} AS p0 FROM (
        SELECT ${sidExpr} AS sid, e.ts, e.id, COALESCE(e.props ->> 'url', e.props ->> 'screen', '') AS u
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, q.filters, [sql`e.name = ANY(${names}::text[])`, inShard(sidExpr, shard)])}) z`;
  // A "run" is a stretch of consecutive views of the same path (reloads collapse). One window pass numbers the runs and gives each its next
  // run's path; only the last view of a run is kept, so everything after is plain filtering. "C" collation: the session id is only grouped, never ordered for display.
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
  // Sessions are independent: each hash shard of the sessions runs on its own connection and the counts are added up.
  const parts = await shards(fork, async (run, shard) => {
    await preferHash(run);
    return run<Detail>(sql`
      WITH rawp AS (${sourceFor(shard)}), pg AS (SELECT sid, ts, id, ${grouped} AS path FROM rawp),
      runs AS (
        SELECT sid, path, nxt, pos FROM (
          SELECT sid, path, nxt, prev, count(*) FILTER (WHERE prev IS DISTINCT FROM path) OVER (PARTITION BY sid COLLATE "C" ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS pos FROM (
            SELECT sid, ts, id, path, lag(path) OVER w AS prev, lead(path) OVER w AS nxt FROM pg
            WINDOW w AS (PARTITION BY sid COLLATE "C" ORDER BY ts, id)) a) b
        WHERE nxt IS DISTINCT FROM path)
      ${startCut}${endCut}
      SELECT pos::int, path, nxt, count(*)::int AS n FROM seq WHERE pos <= ${steps}::int OR nxt IS NULL GROUP BY pos, path, nxt`);
  });

  // Back to the four row kinds: node (step, path), entry (step 1), exit (no next page, any step), link (step -> next page).
  const by = new Map<string, Row>();
  const add = (kind: Row['kind'], pos: number, path: string, nxt: string | null, n: number) => {
    const k = `${kind}\u0000${pos}\u0000${path}\u0000${nxt ?? ''}`;
    const r = by.get(k) ?? { kind, pos, path, nxt, n: 0 };
    r.n += n;
    by.set(k, r);
  };
  for (const d of parts.flat()) {
    const pos = num(d.pos), n = num(d.n);
    if (pos <= steps) add('node', pos, d.path, null, n);
    if (pos === 1) add('entry', 1, d.path, null, n);
    if (d.nxt === null) add('exit', 0, d.path, null, n);
    else if (pos < steps) add('link', pos, d.path, d.nxt, n);
  }
  const rows = [...by.values()];

  // Ties on the count are ordered by name, so the same data always gives the same lists.
  const top = <T extends { n: number }>(xs: T[], key: (x: T) => string) => xs.sort((a, b) => b.n - a.n || key(a).localeCompare(key(b))).slice(0, limit);
  const of = (k: Row['kind']) => rows.filter((r) => r.kind === k);
  const entries = top(of('entry'), (r) => r.path);
  const id = (pos: number, path: string) => `${pos}:${path}`;
  const linkRows = of('link');
  const links = [...new Set(linkRows.map((r) => r.pos))].flatMap((pos) => top(linkRows.filter((r) => r.pos === pos), (r) => `${r.path}\u0000${r.nxt}`));
  const flat = new Map<string, number>();
  for (const r of linkRows) flat.set(`${r.path}\u0000${r.nxt}`, (flat.get(`${r.path}\u0000${r.nxt}`) ?? 0) + r.n);
  const used = new Set(links.flatMap((r) => [id(r.pos, r.path), id(r.pos + 1, r.nxt!)]));
  const nodeRows = of('node');
  return {
    sessions: of('entry').reduce((a, r) => a + r.n, 0),
    entries: entries.map((r) => ({ path: r.path, sessions: r.n })),
    exits: top(of('exit'), (r) => r.path).map((r) => ({ path: r.path, sessions: r.n })),
    transitions: top([...flat].map(([k, n]) => { const [source, target] = k.split('\u0000'); return { source, target, sessions: n, n }; }), (t) => `${t.source}\u0000${t.target}`).map(({ n: _n, ...t }) => t),
    nodes: nodeRows.filter((r) => used.has(id(r.pos, r.path))).map((r) => ({ id: id(r.pos, r.path), step: r.pos, path: r.path, sessions: r.n })),
    links: links.map((r) => ({ source: id(r.pos, r.path), target: id(r.pos + 1, r.nxt!), value: r.n })),
  };
}
