import { FROM_EVENTS, UID, globToRegex, num, pathSql, sql, whereSql, type Filters, type Run, type Scope } from './common.js';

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

export async function paths(run: Run, s: Scope, q: PathsSpec): Promise<PathsResult> {
  const steps = Math.min(q.steps ?? 5, 10);
  const limit = Math.min(q.limit ?? 20, 200);
  const names = q.events?.length ? q.events : ['$pageview', '$screen'];
  const url = sql`COALESCE(e.props ->> 'url', e.props ->> 'screen', '')`;
  const grouped = (q.groupPatterns ?? []).slice(0, 50).reduce(
    (acc, pat) => sql`CASE WHEN p0 ~ ${globToRegex(pat)}::text THEN ${pat}::text ELSE ${acc} END`, sql`p0`);
  const startRe = q.startPath ? globToRegex(q.startPath) : null;
  const endRe = q.endPath ? globToRegex(q.endPath) : null;
  const rows = await run<Row>(sql`
    WITH rawp AS (
      SELECT sid, ts, ${pathSql(sql`u`)} AS p0 FROM (
        SELECT COALESCE(e.session_id, ${UID}) AS sid, e.ts, ${url} AS u
        FROM ${FROM_EVENTS}
        WHERE ${whereSql(s, q.filters, [sql`e.name = ANY(${names}::text[])`])}) z
    ), pg AS (SELECT sid, ts, ${grouped} AS path FROM rawp),
    d1 AS (SELECT sid, ts, path FROM (SELECT *, lag(path) OVER (PARTITION BY sid ORDER BY ts) AS prev FROM pg) x WHERE prev IS DISTINCT FROM path),
    n1 AS (SELECT sid, path, row_number() OVER (PARTITION BY sid ORDER BY ts) AS pos FROM d1),
    c1 AS (
      SELECT sid, path, row_number() OVER (PARTITION BY sid ORDER BY pos) AS pos FROM (
        SELECT *, min(pos) FILTER (WHERE ${startRe ? sql`path ~ ${startRe}::text` : sql`true`}) OVER (PARTITION BY sid) AS sp FROM n1) x
      WHERE sp IS NOT NULL AND pos >= sp),
    c2 AS (
      SELECT sid, path, pos FROM (
        SELECT *, min(pos) FILTER (WHERE ${endRe ? sql`path ~ ${endRe}::text` : sql`false`}) OVER (PARTITION BY sid) AS ep FROM c1) x
      WHERE ${endRe ? sql`ep IS NOT NULL AND pos <= ep` : sql`true`}),
    seq AS (SELECT sid, path, pos, lead(path) OVER (PARTITION BY sid ORDER BY pos) AS nxt FROM c2)
    SELECT 'node' AS kind, pos::int, path, NULL::text AS nxt, count(*)::int AS n FROM seq WHERE pos <= ${steps}::int GROUP BY pos, path
    UNION ALL SELECT 'entry', 1, path, NULL, count(*)::int FROM seq WHERE pos = 1 GROUP BY path
    UNION ALL SELECT 'exit', 0, path, NULL, count(*)::int FROM seq WHERE nxt IS NULL GROUP BY path
    UNION ALL SELECT 'link', pos::int, path, nxt, count(*)::int FROM seq WHERE nxt IS NOT NULL AND pos < ${steps}::int GROUP BY pos, path, nxt`);

  const top = <T extends { n: number }>(xs: T[]) => xs.sort((a, b) => b.n - a.n).slice(0, limit);
  const of = (k: Row['kind']) => rows.filter((r) => r.kind === k).map((r) => ({ ...r, n: num(r.n), pos: num(r.pos) }));
  const entries = top(of('entry'));
  const id = (pos: number, path: string) => `${pos}:${path}`;
  const linkRows = of('link');
  const links = [...new Set(linkRows.map((r) => r.pos))].flatMap((pos) => top(linkRows.filter((r) => r.pos === pos)));
  const flat = new Map<string, number>();
  for (const r of linkRows) flat.set(`${r.path}\u0000${r.nxt}`, (flat.get(`${r.path}\u0000${r.nxt}`) ?? 0) + r.n);
  const used = new Set(links.flatMap((r) => [id(r.pos, r.path), id(r.pos + 1, r.nxt!)]));
  const nodeRows = of('node');
  return {
    sessions: of('entry').reduce((a, r) => a + r.n, 0),
    entries: entries.map((r) => ({ path: r.path, sessions: r.n })),
    exits: top(of('exit')).map((r) => ({ path: r.path, sessions: r.n })),
    transitions: top([...flat].map(([k, n]) => { const [source, target] = k.split('\u0000'); return { source, target, sessions: n, n }; })).map(({ n: _n, ...t }) => t),
    nodes: nodeRows.filter((r) => used.has(id(r.pos, r.path))).map((r) => ({ id: id(r.pos, r.path), step: r.pos, path: r.path, sessions: r.n })),
    links: links.map((r) => ({ source: id(r.pos, r.path), target: id(r.pos + 1, r.nxt!), value: r.n })),
  };
}
