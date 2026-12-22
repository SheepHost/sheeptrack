import { Bounds, Issue, IssueSeen, IssueStatus, Occurrence } from '../../core/api-observe';
import { Filters } from '../../core/filters';

/** Status filter of the list: the default view hides what is done with. */
export const STATUS_FILTERS = { active: 'open,regressed', resolved: 'resolved', ignored: 'ignored', all: 'open,regressed,resolved,ignored' } as const;
export type StatusFilter = keyof typeof STATUS_FILTERS;
export const ISSUE_SORTS = ['lastSeen', 'people', 'firstSeen', 'count'] as const;

export const isStatusFilter = (v: unknown): v is StatusFilter => typeof v === 'string' && Object.hasOwn(STATUS_FILTERS, v); // not `in`: `?status=constructor` walks the prototype
export const isIssueSort = (v: unknown): v is (typeof ISSUE_SORTS)[number] => ISSUE_SORTS.includes(v as never);

export function parseIssueParams(p: Record<string, unknown>): { status: StatusFilter; sort: (typeof ISSUE_SORTS)[number]; q: string | null } {
  return { status: isStatusFilter(p['status']) ? p['status'] : 'active', sort: isIssueSort(p['sort']) ? p['sort'] : 'lastSeen', q: typeof p['q'] === 'string' && p['q'] ? p['q'] : null };
}

export function toIssuesQuery(o: { status: StatusFilter; sort: string; q: string | null }, g: Pick<Filters, 'version'>, b: Bounds, cursor?: string | null) {
  return { status: STATUS_FILTERS[o.status], sort: o.sort, q: o.q ?? undefined, version: g.version ?? undefined, from: b.from.toISOString(), to: b.to.toISOString(), limit: 25, cursor: cursor ?? undefined };
}

// ---- stack frames linked to the code on GitHub (R11) ----
export interface StackSegment { text: string; href?: string }
export interface GithubSource { htmlUrl: string; sourceRoot: string; tagPrefix: string }

/**
 * A commit (short or full sha) is a ref as it is; anything else is a version, turned into its tag with the prefix. An all-digit
 * release (CalVer 20261206, a build number) is a version: short shas need at least one letter a–f, a full one is 40 hex characters.
 */
const isSha = (r: string) => /^[0-9a-f]{40}$/i.test(r) || (/^[0-9a-f]{7,39}$/i.test(r) && /[a-f]/i.test(r));
// Where a frame names its file: "at fn (src:12:3)", "at src:12:3" (V8), "fn@src:12:3" (Firefox, Safari).
const FRAMES = [
  /^(\s*at\s.*?\()(([^()]+?):(\d+)(?::\d+)?)(\).*)$/,
  /^(\s*at\s+)(([^\s()]+?):(\d+)(?::\d+)?)(\s*)$/,
  /^([^@\s]*@)(([^@]+?):(\d+)(?::\d+)?)(\s*)$/,
];

/**
 * Source path of a resolved frame inside the repo, or null when it cannot be one: dependencies (node_modules), http(s) and other
 * URLs, absolute paths, `..` in the middle. `webpack://app/src/a.ts`, `webpack:///./src/a.ts` and `../../src/a.ts` give `src/a.ts`.
 */
export function repoPath(source: string): string | null {
  let s = source.trim().replace(/\\/g, '/');
  if (/(^|\/)node_modules\//.test(s)) return null;
  s = s.replace(/^webpack:\/\/[^/]*\//, '');
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('/')) return null; // http(s):, file:, C:, data:… and absolute paths
  s = s.replace(/^(\.\.?\/)+/, '');
  if (!s || s.split('/').some((x) => x === '..' || x === '.' || x === '')) return null;
  return s;
}

/**
 * Repo URL of `path` at `release`, line `line`; null without a usable release or repo URL. The release comes from the client: a ref
 * holding `.` or `..` segments ('../../evil/x/blob/main') would make the link leave the repo, so it gives no link at all.
 */
export function githubBlobUrl(gh: GithubSource, release: string | null | undefined, path: string, line: number): string | null {
  const r = typeof release === 'string' ? release.trim() : '';
  if (!r || !/^https?:\/\//i.test(gh.htmlUrl)) return null;
  const ref = isSha(r) ? r : `${gh.tagPrefix}${r}`;
  const file = `${gh.sourceRoot}${path}`;
  if ([ref, file].some((s) => s.split('/').some((x) => x === '.' || x === '..' || x === ''))) return null;
  const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
  const base = `${gh.htmlUrl.replace(/\/+$/, '')}/blob/`;
  let url: URL;
  try { url = new URL(`${base}${enc(ref)}/${enc(file)}#L${line}`); } catch { return null; }
  return url.href.startsWith(new URL(base).href) ? url.href : null; // resolved URL (dot segments applied) still inside the repo
}

/** Event props keep their JSON types: a stack sent as an object or a number is shown as text, never thrown on. */
const asText = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * The stack as text and link segments (rendered as text nodes, never as HTML). Without a repo or a string release: one text segment.
 * Both come from the client, so neither is trusted to be a string.
 */
export function githubFrameLinks(rawStack: unknown, release: unknown, gh: GithubSource | null): StackSegment[] {
  const stack = asText(rawStack);
  if (!gh || typeof release !== 'string' || !release.trim()) return [{ text: stack }];
  const out: StackSegment[] = [];
  const text = (t: string) => { if (!t) return; const last = out[out.length - 1]; if (last && !last.href) last.text += t; else out.push({ text: t }); };
  stack.split('\n').forEach((line, i) => {
    if (i) text('\n');
    const m = FRAMES.map((re) => re.exec(line)).find(Boolean);
    const path = m && repoPath(m[3]);
    const href = m && path ? githubBlobUrl(gh, release, path, Number(m[4])) : null;
    if (!m || !href) return text(line);
    text(m[1]);
    out.push({ text: m[2], href });
    text(m[5]);
  });
  return out;
}

/** Status after an action, applied optimistically before the server answers. */
export const withStatus = (i: Issue, status: 'open' | 'resolved' | 'ignored'): Issue => ({ ...i, status, resolvedVersion: status === 'resolved' ? i.lastVersion : null });
export const canTransition = (from: IssueStatus, to: 'open' | 'resolved' | 'ignored') => (to === 'open' ? from !== 'open' && from !== 'regressed' : from !== to);

/** The sentence that says what the visitor saw: a translation key and its values. */
export function seenSentence(s: IssueSeen): { key: string; params?: Record<string, string | number> } {
  if (s.kind === 'request') return { key: s.afterClick ? 'errors.seen.requestAfterClick' : 'errors.seen.request', params: { status: s.status, path: s.path } };
  return { key: `errors.seen.${s.kind}${s.button ? 'Button' : ''}` };
}

/** Occurrences that failed the same way: one stack to read, then the times it happened. */
export interface OccurrenceGroup { first: Occurrence; shown: Occurrence[]; more: Occurrence[] }
const SHOWN = 3;

/** Groups the occurrences (newest first) by message and stack, so that the same failure 12 times is not 12 identical cards. */
export function groupOccurrences(list: readonly Occurrence[]): OccurrenceGroup[] {
  const groups = new Map<string, Occurrence[]>();
  for (const o of list) {
    const key = JSON.stringify([o.message, o.stackResolved ?? o.stack]), g = groups.get(key);
    if (g) g.push(o); else groups.set(key, [o]);
  }
  // One row more than the limit is shown as it is: a button to open a single row costs as much room as the row.
  return [...groups.values()].map((g) => { const n = g.length <= SHOWN + 1 ? g.length : SHOWN; return { first: g[0], shown: g.slice(0, n), more: g.slice(n) }; });
}
