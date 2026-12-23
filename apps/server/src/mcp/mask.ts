import { BadRequestException } from '@nestjs/common';
import { PATHS_DEFAULT_LIMIT, PATHS_MAX_LIMIT } from '../analytics/sql/paths.js';
import { WEB_TOP } from '../analytics/sql/web.js';
import { ROUTE_WORDS, cleanUrl, scrub } from '../core/timeline.js';

// Page paths in MCP answers: a path can hold a person (/u/jane-doe, /reset-password/<token>), and the guide promises that no
// personal data leaves. Same rule as the session summaries (cleanUrl: only common route words are kept, any other segment, the
// first included, becomes :param). It applies to MCP outputs only: the REST API keeps returning paths as measured.

/**
 * A page path as an agent may see it: route words kept, other segments replaced by `:param`, no query string, always one leading
 * slash. Anything holding a slash or a backslash is a path (cleanUrl reads it as one, never as "//host/…": '//jane-doe/settings'
 * gives '/:param/settings', and so does 'example.com/u/jane' written without its leading slash). A mobile screen name
 * ('CheckoutScreen', no slash at all) is not a URL: only identifier shapes are redacted.
 */
export function maskPath(path: unknown): string {
  if (typeof path !== 'string') return '';
  return /[\\/]/.test(path) ? cleanUrl(path) : scrub(path);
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

/** Added to an answer whose merged rows may undercount (see maskWebResult). */
export const APPROXIMATE_NOTE = 'Some rows were merged after masking (paths: only route words are kept; utm values: e-mail and id shapes are redacted), but the lists were cut at their size limit BEFORE masking: a merged row only adds up the values that made the cut, so its count can be too low. Totals (pageviews, visitors, sessions) are exact; ranks and shares of merged rows are lower bounds.';

/** A list as long as its limit may have been cut, and masking changed at least one of its rows: the merged counts are lower bounds. */
const mayUndercount = (rows: unknown[], limit: number, raw: (r: Record<string, unknown>) => string[], masked: (r: Record<string, unknown>) => string[]) =>
  rows.length >= limit && rows.some((r) => rec(r) && raw(r).some((v, i) => v !== masked(r)[i]));

const approximateFlag = (on: boolean) => (on ? { approximate: true, note: APPROXIMATE_NOTE } : {});

/** get_project_overview: `pages` and `entryPages` masked as paths, `sources` and `campaigns` (utm values typed by whoever builds the
 *  link) redacted like free text. Pageviews add up exactly when rows merge; visitors are added up too, so a merged row may count a
 *  visitor who saw several of its pages twice (never more than the project's visitors). The top 10 is taken on the raw values, so a merged
 *  row is a lower bound: the answer then says `approximate: true`. */
export function maskWebResult<T>(web: T): T {
  if (!rec(web)) return web;
  const total = n(web.visitors);
  let approximate = false;
  const rank = (rows: unknown, mask: (v: unknown) => string): unknown => {
    const list = arr(rows);
    if (mayUndercount(list, WEB_TOP, (r) => [String(r.value)], (r) => [mask(r.value)])) approximate = true;
    return byCount(
      merge(list, (r) => mask(r.value), (r) => ({ ...r, value: mask(r.value), pageviews: n(r.pageviews), visitors: n(r.visitors) }),
        (into, r) => { into.pageviews += n(r.pageviews); into.visitors = Math.min(into.visitors + n(r.visitors), total || Infinity); }),
      (r) => r.pageviews, (r) => r.value);
  };
  const free = (v: unknown) => scrub(v);
  const out = { ...web, pages: rank(web.pages, maskPath), entryPages: rank(web.entryPages, maskPath) } as Record<string, unknown>;
  if ('sources' in web) out.sources = rank(web.sources, free);
  for (const k of ['campaigns', 'mediums', 'terms', 'contents'] as const) if (k in web) out[k] = rank(web[k], free);
  return { ...out, ...approximateFlag(approximate) } as T;
}

/** query_paths: every path (entries, exits, transitions, nodes, links) masked; merged rows add their sessions (nodes and links keep their order).
 *  `limit` is the one the analysis ran with: the lists are cut to it before masking, so a full list with a masked path is a lower
 *  bound (`approximate: true`). */
export function maskPathsResult<T>(res: T, limit = PATHS_DEFAULT_LIMIT): T {
  if (!rec(res)) return res;
  const cap = Math.min(limit, PATHS_MAX_LIMIT);
  // A node id is `<step>:<path>`: the step is a number, so the first colon splits it.
  const maskId = (id: unknown) => { const s = String(id); const i = s.indexOf(':'); return i < 0 ? maskPath(s) : `${s.slice(0, i)}:${maskPath(s.slice(i + 1))}`; };
  const counted = (rows: unknown, field: string, key: (r: Record<string, unknown>) => string, make: (r: Record<string, unknown>) => Record<string, unknown>) =>
    merge(arr(rows), key, (r) => ({ ...make(r), [field]: n(r[field]) }), (into, r) => { into[field] = n(into[field]) + n(r[field]); });
  const entries = counted(res.entries, 'sessions', (r) => maskPath(r.path), (r) => ({ ...r, path: maskPath(r.path) }));
  const exits = counted(res.exits, 'sessions', (r) => maskPath(r.path), (r) => ({ ...r, path: maskPath(r.path) }));
  const transitions = counted(res.transitions, 'sessions', (r) => `${maskPath(r.source)}\u0000${maskPath(r.target)}`, (r) => ({ ...r, source: maskPath(r.source), target: maskPath(r.target) }));
  const nodes = counted(res.nodes, 'sessions', (r) => maskId(r.id), (r) => ({ ...r, id: maskId(r.id), path: maskPath(r.path) }));
  const links = counted(res.links, 'value', (r) => `${maskId(r.source)}\u0000${maskId(r.target)}`, (r) => ({ ...r, source: maskId(r.source), target: maskId(r.target) }));
  // entries, exits and transitions are cut to `limit`; links are cut to `limit` per step, so the whole list is at least that long once a step is full.
  const approximate =
    mayUndercount(arr(res.entries), cap, (r) => [String(r.path)], (r) => [maskPath(r.path)])
    || mayUndercount(arr(res.exits), cap, (r) => [String(r.path)], (r) => [maskPath(r.path)])
    || mayUndercount(arr(res.transitions), cap, (r) => [String(r.source), String(r.target)], (r) => [maskPath(r.source), maskPath(r.target)])
    || mayUndercount(arr(res.links), cap, (r) => [String(r.source), String(r.target)], (r) => [maskId(r.source), maskId(r.target)]);
  const sessions = (r: Record<string, unknown>) => n(r.sessions);
  return {
    ...res,
    entries: byCount(entries, sessions, (r) => String(r.path)),
    exits: byCount(exits, sessions, (r) => String(r.path)),
    transitions: byCount(transitions, sessions, (r) => `${r.source}\u0000${r.target}`),
    nodes,
    links,
    ...approximateFlag(approximate),
  } as T;
}

// ---- what an agent may ask for: no oracle on the masked segments ----

/**
 * A path pattern an agent may pass to query_paths (startPath, endPath, groupPatterns). The answer hides every segment that is not a
 * route word, but the number of sessions would give it away again: `/u/a*` counts the people whose name starts with "a", and
 * `/u/b*`, `/u/ba*`... spell the name one character at a time. So a segment is only accepted whole and when it is a route word
 * (the list that masking keeps), `:param` (what the answers show for any other segment) or `*` / `**`. `:param` is sent as `*`.
 * A pattern with no slash is a mobile screen name, which the answers show as it is: accepted as an exact name, without wildcard.
 */
export function pathPattern(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const p = String(raw);
  const bad = (why: string) => new BadRequestException(`${field}: ${why}. Use whole route segments (${[...ROUTE_WORDS].slice(0, 6).join(', ')}, ...), :param or *, e.g. /products/* or /:param/settings; a name or an id inside the pattern would let the count reveal what the answers mask.`);
  if (!/[\\/]/.test(p)) {
    if (p.includes('*')) throw bad(`"${p}": a screen name takes no wildcard`);
    return p;
  }
  if (p.includes('\\') || !p.startsWith('/')) throw bad(`"${p}" must start with / and use / only`);
  return p.split('/').map((seg, i) => {
    if (i === 0 || seg === '' || seg === '*' || seg === '**') return seg;
    if (seg === ':param') return '*';
    if (seg === seg.toLowerCase() && ROUTE_WORDS.has(seg)) return seg;
    throw bad(`segment "${seg}" is not a route word`);
  }).join('/');
}

// ---- numeric aggregations and free text ----

/** Fewest events a value statistic (sum, avg, min, max, percentiles) may rest on: with fewer, the figure is one person's value. */
export const MIN_GROUP = 5;

/** Property names that hold an identifier or a contact detail: id, user_id, userId, email, phone, token, ip, session, name... */
const IDENTIFIER_WORD = /(^|[^a-z0-9])(id|ids|uid|uuid|guid|email|e-?mail|phone|tel|mobile|token|secret|password|passwd|ip|ssn|iban|card|distinct)([^a-z0-9]|$)|(user|account|customer|member|visitor|session|device|person)(id|uid)$/i;
/** camelCase: case matters here ('userId' ends with a word, 'paid' does not). */
const IDENTIFIER_CAMEL = /[a-z0-9](Id|Ids|Uid|Uuid|Guid|Email|Phone|Token|Ip)([A-Z_.-]|$)/;

/** sum / avg / min / max / percentiles of a property that is an identifier would hand out identifiers (min of user_id is a user id). */
export function checkValueProperty(property: unknown): void {
  if (typeof property === 'string' && (IDENTIFIER_WORD.test(property) || IDENTIFIER_CAMEL.test(property))) {
    throw new BadRequestException(`property "${property.slice(0, 60)}" looks like an identifier or a personal detail: numeric statistics are not available on it. Use a measure property (amount, duration, count...).`);
  }
}

export const SUPPRESSED_NOTE = `Values computed from fewer than ${MIN_GROUP} events are returned as null: a statistic on so few events is one person's value.`;

/**
 * query_trends: sum / avg / min / max / percentile points that rest on fewer than MIN_GROUP events become null.
 * `counts` is the same query with math 'total' (one series per series, same ids, filtered to events that carry the property).
 */
export function suppressSmallGroups<T>(res: T, counts: unknown, valued: ReadonlySet<string>): T {
  if (!rec(res)) return res;
  let hit = false;
  const cut = (group: unknown, ref: unknown): unknown => {
    if (!rec(group)) return group;
    const by = new Map(arr(rec(ref) ? ref.series : []).filter(rec).map((s) => [String(s.id), s]));
    const series = arr(group.series).map((s) => {
      if (!rec(s) || !valued.has(String(s.id))) return s;
      const c = by.get(String(s.id));
      const few = (x: unknown) => !(typeof x === 'number' && x >= MIN_GROUP); // a missing count counts as too few
      const data = arr(s.data).map((v, i) => {
        if (v === null || !few(arr(c?.data)[i])) return v;
        hit = true; return null;
      });
      const total = s.total === null || !few(c?.total) ? s.total : (hit = true, null);
      return { ...s, data, total };
    });
    return { ...group, series };
  };
  const out: Record<string, unknown> = { ...(cut(res, counts) as object) };
  if (rec(res.previous)) out.previous = cut(res.previous, rec(counts) ? counts.previous : undefined);
  if (hit) out.note = SUPPRESSED_NOTE;
  return out as T;
}

export const FEW_BUYERS_NOTE = `Amounts that rest on fewer than ${MIN_GROUP} buyers, or that are split between several currencies, are returned as null: they could be one person's spending.`;

/**
 * query_funnel: the revenue of a group of fewer than MIN_GROUP buyers becomes null, and so do amounts in several currencies (the number
 * of buyers is known for the group, not for each currency). get_experiment_results: same rule on the figures of each variant, and the
 * comparisons go with either side of them (they would give the hidden average back).
 */
export function suppressFewBuyers<T>(res: T): T {
  let hit = false;
  const few = (x: Record<string, unknown>) => !(typeof x.buyers === 'number' && x.buyers >= MIN_GROUP);
  const groups = (r: Record<string, unknown>) => ({ ...r, groups: arr(r.groups).map((g) => {
    if (!rec(g) || !rec(g.revenue) || !(few(g.revenue) ? arr(g.revenue.amounts).some((a) => rec(a) && a.amount !== 0) : arr(g.revenue.amounts).length > 1)) return g;
    hit = true; return { ...g, revenue: { ...g.revenue, amounts: null } };
  }) });
  if (!rec(res)) return res;
  const out: Record<string, unknown> = { ...res };
  if (Array.isArray(res.groups)) Object.assign(out, groups(res));
  if (rec(res.previous) && Array.isArray(res.previous.groups)) out.previous = groups(res.previous);
  if (rec(res.revenue) && Array.isArray(res.revenue.variants)) {
    const list = res.revenue.variants.filter(rec), hidden = (v: Record<string, unknown>) => few(v) && v.revenue !== 0;
    const control = list.find((v) => v.variant === (res.revenue as Record<string, unknown>).control);
    if (list.some(hidden)) {
      hit = true;
      out.revenue = { ...res.revenue, minSampleSizePerVariant: control && hidden(control) ? null : res.revenue.minSampleSizePerVariant,
        variants: list.map((v) => ({ ...v, ...(hidden(v) ? { revenue: null, perUser: null, stdDev: null } : {}), comparison: hidden(v) || (control && hidden(control)) ? null : v.comparison })) };
    }
  }
  if (hit) out.note = FEW_BUYERS_NOTE;
  return out as T;
}

/** Free text under the given keys (event names, labels, variant keys...) redacted, wherever they sit in the answer; other values untouched. */
export function scrubFields<T>(value: T, keys: ReadonlySet<string>, clean: (s: string) => string = scrub): T {
  if (Array.isArray(value)) return value.map((v) => scrubFields(v, keys, clean)) as T;
  if (!rec(value) || value instanceof Date) return value; // a Date has no entries: it would become {}
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' && keys.has(k) ? clean(v) : scrubFields(v, keys, clean)])) as T;
}
