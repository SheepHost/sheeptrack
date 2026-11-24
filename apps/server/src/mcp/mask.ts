import { cleanUrl, scrub } from '../replay-ai/timeline.js';

// Page paths in MCP answers: a path can hold a person (/u/jane-doe, /reset-password/<token>), and the guide promises that no
// personal data leaves. Same rule as the session summaries (cleanUrl: only common route words are kept, any other segment, the
// first included, becomes :param). It applies to MCP outputs only: the REST API keeps returning paths as measured.

/**
 * A page path as an agent may see it: route words kept, other segments replaced by `:param`, no query string.
 * A mobile screen name ('CheckoutScreen', no leading slash) is not a URL: only identifier shapes are redacted.
 */
export function maskPath(path: unknown): string {
  if (typeof path !== 'string') return '';
  return path.startsWith('/') ? cleanUrl(path) : scrub(path);
}

const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Rows that collapse onto the same masked key are added up; the first occurrence keeps its place. */
function merge<T>(rows: unknown[], key: (r: Record<string, unknown>) => string, make: (r: Record<string, unknown>) => T, add: (into: T, r: Record<string, unknown>) => void): T[] {
  const by = new Map<string, T>();
  for (const r of rows) {
    if (!rec(r)) continue;
    const k = key(r);
    const cur = by.get(k);
    if (cur) add(cur, r); else by.set(k, make(r));
  }
  return [...by.values()];
}

/** Largest counts first, ties by name: the order the analyses use, kept after merging. */
const byCount = <T extends object>(rows: T[], count: (r: T) => number, name: (r: T) => string) =>
  rows.sort((a, b) => count(b) - count(a) || name(a).localeCompare(name(b)));

/** get_project_overview: `pages` and `entryPages` masked. Pageviews add up exactly when paths merge; visitors are added up too,
 *  so a merged row may count a visitor who saw several of its pages twice (never more than the project's visitors). */
export function maskWebResult<T>(web: T): T {
  if (!rec(web)) return web;
  const total = n(web.visitors);
  const rank = (rows: unknown): unknown => merge(arr(rows), (r) => maskPath(r.value), (r) => ({ ...r, value: maskPath(r.value), pageviews: n(r.pageviews), visitors: n(r.visitors) }),
    (into, r) => { into.pageviews += n(r.pageviews); into.visitors = Math.min(into.visitors + n(r.visitors), total || Infinity); });
  const out = { ...web, pages: rank(web.pages), entryPages: rank(web.entryPages) } as Record<string, unknown>;
  for (const k of ['pages', 'entryPages']) out[k] = byCount(out[k] as { pageviews: number; value: string }[], (r) => r.pageviews, (r) => r.value);
  return out as T;
}

/** query_paths: every path (entries, exits, transitions, nodes, links) masked; merged rows add their sessions (nodes and links keep their order). */
export function maskPathsResult<T>(res: T): T {
  if (!rec(res)) return res;
  // A node id is `<step>:<path>`: the step is a number, so the first colon splits it.
  const maskId = (id: unknown) => { const s = String(id); const i = s.indexOf(':'); return i < 0 ? maskPath(s) : `${s.slice(0, i)}:${maskPath(s.slice(i + 1))}`; };
  const counted = (rows: unknown, field: string, key: (r: Record<string, unknown>) => string, make: (r: Record<string, unknown>) => Record<string, unknown>) =>
    merge(arr(rows), key, (r) => ({ ...make(r), [field]: n(r[field]) }), (into, r) => { into[field] = n(into[field]) + n(r[field]); });
  const entries = counted(res.entries, 'sessions', (r) => maskPath(r.path), (r) => ({ ...r, path: maskPath(r.path) }));
  const exits = counted(res.exits, 'sessions', (r) => maskPath(r.path), (r) => ({ ...r, path: maskPath(r.path) }));
  const transitions = counted(res.transitions, 'sessions', (r) => `${maskPath(r.source)}\u0000${maskPath(r.target)}`, (r) => ({ ...r, source: maskPath(r.source), target: maskPath(r.target) }));
  const nodes = counted(res.nodes, 'sessions', (r) => maskId(r.id), (r) => ({ ...r, id: maskId(r.id), path: maskPath(r.path) }));
  const links = counted(res.links, 'value', (r) => `${maskId(r.source)}\u0000${maskId(r.target)}`, (r) => ({ ...r, source: maskId(r.source), target: maskId(r.target) }));
  const sessions = (r: Record<string, unknown>) => n(r.sessions);
  return {
    ...res,
    entries: byCount(entries, sessions, (r) => String(r.path)),
    exits: byCount(exits, sessions, (r) => String(r.path)),
    transitions: byCount(transitions, sessions, (r) => `${r.source}\u0000${r.target}`),
    nodes,
    links,
  } as T;
}
