import { TimelineEvent } from '../../core/api-observe';

// The visit told as a story: pages (journey), plain rows grouped under each page, and the problems worth a look.
// Pure functions over the session events; times are ms from the replay origin, like everything the player reports.

export type TargetKind = 'button' | 'link' | 'field' | 'other';
/** What was clicked. `label` is read from the selector (`button#add-to-cart` -> "add to cart"); the player may give a better one. */
export interface Target { kind: TargetKind; label: string | null }
/** `count`: how many times in a row the same request failed, when more than once. */
export interface FailedRequest { method: string; path: string; status: number; count?: number }
const sameRequest = (a: FailedRequest, b: FailedRequest) => a.method === b.method && a.path === b.path && a.status === b.status;

export interface Visit {
  /** Position in the journey. */
  i: number;
  t: number;
  /** Next page view, or the end of the session. */
  end: number;
  /** Path without host or query, with a `#/route` hash kept ('/' for the home page), or the screen name on mobile. */
  path: string;
  /** Address of the page (http/https only: not a screen of an app). */
  url?: string;
  /** How far down the page the visitor scrolled, 0-100, null when the SDK did not say. */
  scroll: number | null;
  /** Custom events fired on this page, in order, without duplicates. */
  tags: string[];
  problems: number;
}

interface RowBase { id: string; t: number; visit: number }
export type StoryRow =
  | (RowBase & { type: 'page' })
  /** One click; `events` = custom events it fired (data-pt-event); `request` = a request that failed right after it. */
  | (RowBase & { type: 'click'; target: Target; clicks: number[]; events: string[]; request?: FailedRequest })
  /** Clicks on one target within a few seconds that went wrong: errors, repeated clicks, or nothing happening. */
  | (RowBase & { type: 'burst'; end: number; target: Target; clicks: number[]; errors: number; error: string | null; rage: boolean; dead: number; events: string[]; request?: FailedRequest })
  | (RowBase & { type: 'request'; request: FailedRequest })
  | (RowBase & { type: 'error'; count: number; message: string })
  | (RowBase & { type: 'event'; name: string })
  | (RowBase & { type: 'idle'; ms: number });

export type ProblemRow = Extract<StoryRow, { type: 'burst' | 'request' | 'error' }> | (Extract<StoryRow, { type: 'click' }> & { request: FailedRequest });

export type Source =
  | { kind: 'campaign'; campaign: string; source: string | null }
  | { kind: 'utm'; source: string }
  | { kind: 'referrer'; host: string }
  | { kind: 'direct' };

export interface Story {
  visits: Visit[];
  /** Sorted by time; page rows open each page. */
  rows: StoryRow[];
  problems: ProblemRow[];
  source: Source | null;
}

/** Clicks on the same target closer than this are one group. */
export const BURST_GAP_MS = 2000;
/** An error, a failed request or a "nothing happened" this soon after the last click of a group belongs to it. */
const FOLLOW_MS = 2500;
/** No event at all for longer than this is told as a pause. */
export const IDLE_MS = 20_000;
/** A custom event fired by a click (data-pt-event) carries the click's selector and the same time, give or take. */
const SAME_CLICK_MS = 100;
/** The same error, or the same failed request, again within this time is counted on the first row. */
const FOLD_MS = 5000;

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : '');
const failed = (status: unknown) => typeof status === 'number' && (status >= 400 || status === 0);
const isPage = (name: string) => name === '$pageview' || name === '$screen';

/** A `#/route` hash names a page in a hash-routed app; the web SDK keeps it for that reason (and drops any other hash). */
const ROUTE_HASH = /^#\/[^?=&]*$/;
const routeOf = (hash: string): string => (ROUTE_HASH.test(hash) ? hash : '');

/** Path of a URL ('/' for the home page), with its `#/route` hash if any. Relative URLs and screen names are kept as they are. */
export function pathOf(url: string): string {
  if (!url) return '';
  try { const u = new URL(url); return ((u.pathname || '/') + routeOf(u.hash)).slice(0, 200); } catch { return url.split(/[?#]/)[0].slice(0, 200) || '/'; }
}
const pageKey = (url: string): string => { try { const u = new URL(url); return u.origin + u.pathname + routeOf(u.hash); } catch { return url.split(/[?#]/)[0]; } };

/** Request path for a sentence: path only when it is on the visited site, host + path otherwise. */
function requestPath(url: string, site: string | undefined): string {
  try {
    const u = new URL(url, site ?? 'http://unknown.invalid');
    const same = site ? new URL(site).host === u.host : u.host === 'unknown.invalid';
    return (same ? '' : u.host) + u.pathname;
  } catch { return url.split(/[?#]/)[0].slice(0, 200); }
}

/** Readable words from a selector part: `#add-to-cart` -> "add to cart", `.btnPrimary` -> "btn primary". */
const words = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 60);

/**
 * What a click hit, from the CSS path the SDK records (tag, `#id` or first class, at most 4 levels) and its `tag` prop.
 * The label comes from the last level's id, else its first class; a bare tag gives no label.
 */
export function targetOf(selector: string, tag?: string): Target {
  const last = selector.split('>').pop()?.trim() ?? '';
  const m = /^([a-zA-Z][\w-]*)?(?:#([\w-]+))?(?:\.([\w-]+))?/.exec(last);
  const t = (tag || m?.[1] || '').toLowerCase();
  const kind: TargetKind = t === 'button' ? 'button' : t === 'a' ? 'link' : t === 'input' || t === 'textarea' || t === 'select' ? 'field' : 'other';
  const raw = m?.[2] ?? m?.[3] ?? '';
  const label = raw ? words(raw) : '';
  return { kind, label: label || null };
}

/** Where the visitor came from, read on the first page view: campaign (utm), referring site, or direct. */
export function sourceOf(props: Record<string, unknown> | undefined): Source | null {
  if (!props) return null;
  const campaign = str(props['utm_campaign'], 80), source = str(props['utm_source'], 80);
  if (campaign) return { kind: 'campaign', campaign, source: source || null };
  if (source) return { kind: 'utm', source };
  const ref = str(props['referrer'], 2000), url = str(props['url'], 2000);
  if (ref) {
    try {
      const r = new URL(ref), host = r.host.replace(/^www\./, '');
      let own = '';
      try { own = new URL(url).host.replace(/^www\./, ''); } catch { /* relative page URL: any referrer host is outside */ }
      if (host && host !== own) return { kind: 'referrer', host };
    } catch { /* not a URL: direct */ }
  }
  return { kind: 'direct' };
}

interface Group {
  sel: string; target: Target; seq: number; first: number; last: number; visit: number; id: string;
  clicks: number[]; clickIds: string[]; errorClicks: number; errorEvents: number; error: string | null; rage: boolean; dead: number; request?: FailedRequest;
}

/**
 * Builds the story of a session.
 * - Events are read in time order; each belongs to the page viewed at that moment (the `url` prop of `$network` is the request, not the page).
 * - Clicks on one target within BURST_GAP_MS form a group. A group with an error, a rage click or a dead click is one danger row
 *   (the SDK sends `$autocapture`, `$errorclick`, `$error`, `$rageclick` and `$deadclick` for the same broken button).
 * - A custom event fired by a click (same selector and time) is a line of that click, not a row of its own.
 * - A failed request right after a click is told with that click.
 * - `endMs`: end of the session (last page time spent). `gap`: span the server left out of a long session (never told as a pause).
 */
export function buildStory(events: TimelineEvent[], origin: number, endMs: number, gap?: { from: number; to: number } | null): Story {
  const evs = events.map((e, seq) => ({ e, seq, t: Math.max(0, Date.parse(e.ts) - origin), p: e.props ?? {} }))
    .filter((x) => Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t || a.seq - b.seq);
  // The visited site, for request paths: the `url` of any event but `$network` (whose `url` is the request).
  const site = evs.filter((x) => x.e.name !== '$network').map((x) => str(x.p['url'], 2000)).find((u) => /^https?:\/\//i.test(u));

  // Custom events fired by a click: matched to their $autocapture (data-pt-event + same selector, either order at the same time).
  const firedBy = new Set<number>(); // custom events told as a line of their click
  const fired = new Map<string, string[]>(); // click event id -> custom event it fired
  for (let i = 0; i < evs.length; i++) {
    const x = evs[i];
    if (x.e.name.startsWith('$') || !str(x.p['selector'])) continue;
    for (let j = Math.max(0, i - 6); j < Math.min(evs.length, i + 7); j++) {
      const c = evs[j];
      if (c.e.name !== '$autocapture' || fired.has(c.e.id) || Math.abs(c.t - x.t) > SAME_CLICK_MS || str(c.p['selector']) !== str(x.p['selector']) || str(c.p['pt_event'], 100) !== x.e.name.slice(0, 100)) continue;
      fired.set(c.e.id, [x.e.name.slice(0, 120)]); // a click fires one event
      firedBy.add(i);
      break;
    }
  }

  const visits: Visit[] = [];
  const visitUrls: string[] = [];
  const rows: (StoryRow & { seq: number })[] = [];
  let visit = -1;
  let group: Group | null = null;
  let lastError: (StoryRow & { type: 'error'; seq: number }) | null = null;
  let lastErrorAt = 0;
  let lastRequest: (StoryRow & { type: 'request'; seq: number }) | null = null;
  let lastRequestAt = 0;

  const close = () => {
    const g = group;
    group = null;
    if (!g) return;
    const errors = Math.max(g.errorClicks, g.errorEvents);
    const events = g.clickIds.flatMap((id) => fired.get(id) ?? []);
    if (errors || g.rage || g.dead) {
      rows.push({ type: 'burst', id: g.id, t: g.first, end: g.last, visit: g.visit, seq: g.seq, target: g.target, clicks: g.clicks, errors, error: g.error, rage: g.rage, dead: g.dead, events, request: g.request });
      return;
    }
    // Nothing went wrong: one row per click (a failed request goes with the click just before it).
    g.clicks.forEach((t, k) => {
      const id = g.clickIds[k];
      rows.push({ type: 'click', id, t, visit: g.visit, seq: g.seq + k / 1000, target: g.target, clicks: [t], events: fired.get(id) ?? [], ...(g.request && k === g.clicks.length - 1 ? { request: g.request } : {}) });
    });
  };
  const follows = (t: number, sel: string) => !!group && t - group.last <= FOLLOW_MS && (!sel || sel === group.sel);

  for (let i = 0; i < evs.length; i++) {
    const { e, t, p, seq } = evs[i];
    const sel = str(p['selector']);
    if (isPage(e.name)) {
      close(); lastError = null;
      const url = str(p['url'], 2000) || str(p['screen'], 500) || str(p['name'], 500);
      visits.push({ i: visits.length, t, end: endMs, path: e.name === '$screen' ? url : pathOf(url), ...(e.name !== '$screen' && /^https?:\/\//i.test(url) ? { url } : {}), scroll: null, tags: [], problems: 0 });
      visitUrls.push(url);
      visit = visits.length - 1;
      rows.push({ type: 'page', id: e.id, t, visit, seq });
      continue;
    }
    switch (e.name) {
      case '$autocapture': {
        const key = sel || str(p['tag'], 40);
        if (group && group.sel === key && t - group.last <= BURST_GAP_MS && group.visit === visit) { group.clicks.push(t); group.clickIds.push(e.id); group.last = t; break; }
        close();
        group = { sel: key, target: targetOf(sel, str(p['tag'], 40)), seq, first: t, last: t, visit, id: e.id, clicks: [t], clickIds: [e.id], errorClicks: 0, errorEvents: 0, error: null, rage: false, dead: 0 };
        break;
      }
      case '$errorclick':
        if (group && follows(t, sel)) { group.errorClicks++; group.error ??= str(p['type'], 120) || null; group.last = Math.max(group.last, t); }
        break;
      case '$rageclick':
        if (group && follows(t, sel)) { group.rage = true; group.last = Math.max(group.last, t); }
        else { close(); group = { sel, target: targetOf(sel), seq, first: t, last: t, visit, id: e.id, clicks: [], clickIds: [], errorClicks: 0, errorEvents: 0, error: null, rage: true, dead: 0 }; }
        break;
      case '$deadclick':
        if (group && follows(t, sel)) { group.dead++; group.last = Math.max(group.last, t); }
        else { close(); group = { sel, target: targetOf(sel), seq, first: t, last: t, visit, id: e.id, clicks: [], clickIds: [], errorClicks: 0, errorEvents: 0, error: null, rage: false, dead: 1 }; }
        break;
      case '$error': {
        const message = str(p['message'], 300) || str(p['type'], 120);
        // The SDK pairs an error with the click before it ($errorclick) within 1 s; an error with no such pair is told on its own.
        if (group && (group.errorClicks > group.errorEvents || t - group.last <= 1000)) { group.errorEvents++; group.error = message || group.error; group.last = Math.max(group.last, t); break; }
        if (lastError && lastError.message === message && lastError.visit === visit && t - lastErrorAt <= FOLD_MS) { lastError.count++; lastErrorAt = t; break; }
        lastErrorAt = t;
        lastError = { type: 'error', id: e.id, t, visit, seq, count: 1, message };
        rows.push(lastError);
        break;
      }
      case '$network': {
        if (!failed(p['status'])) break;
        const request: FailedRequest = { method: str(p['method'], 16).toUpperCase() || 'GET', path: requestPath(str(p['url'], 2000), site), status: p['status'] as number };
        if (group && t - group.last <= FOLLOW_MS && group.visit === visit) {
          if (!group.request) { group.request = request; break; }
          // Five clicks on a broken button send five times the same request: one problem, not five.
          if (sameRequest(group.request, request)) { group.request.count = (group.request.count ?? 1) + 1; break; }
        }
        if (lastRequest && lastRequest.visit === visit && t - lastRequestAt <= FOLD_MS && sameRequest(lastRequest.request, request)) { lastRequest.request.count = (lastRequest.request.count ?? 1) + 1; lastRequestAt = t; break; }
        lastRequestAt = t;
        lastRequest = { type: 'request', id: e.id, t, visit, seq, request };
        rows.push(lastRequest);
        break;
      }
      default:
        if (e.name.startsWith('$') || firedBy.has(i)) break;
        rows.push({ type: 'event', id: e.id, t, visit, seq, name: e.name.slice(0, 120) });
    }
  }
  close();

  for (let k = 0; k < visits.length - 1; k++) visits[k].end = Math.max(visits[k].t, visits[k + 1].t);
  if (visits.length) visits[visits.length - 1].end = Math.max(visits[visits.length - 1].t, endMs);

  // How far each page was scrolled: by the URL the event names (it can share its millisecond with the next page view), else by time.
  for (let i = 0; i < evs.length; i++) {
    const { e, t, p } = evs[i];
    if (e.name !== '$scroll_depth' || typeof p['max_pct'] !== 'number' || !Number.isFinite(p['max_pct'])) continue;
    const key = pageKey(str(p['url'], 2000));
    let v: Visit | undefined;
    let atTime: Visit | undefined;
    for (let k = visits.length - 1; k >= 0; k--) {
      if (visits[k].t > t) continue;
      atTime ??= visits[k];
      if (!key || pageKey(visitUrls[k]) === key) { v = visits[k]; break; }
    }
    v ??= atTime;
    if (v) v.scroll = Math.max(v.scroll ?? 0, Math.min(100, Math.max(0, Math.round(p['max_pct'] as number))));
  }

  rows.sort((a, b) => a.t - b.t || a.seq - b.seq);

  // Pauses: nothing told for more than IDLE_MS (page views count as activity). The span cut out of a long session is not a pause.
  const out: StoryRow[] = [];
  let prevEnd: number | null = null;
  for (const r of rows) {
    if (prevEnd !== null && r.t - prevEnd > IDLE_MS && !(gap && gap.from < r.t && gap.to > prevEnd)) {
      out.push({ type: 'idle', id: `idle-${prevEnd}`, t: prevEnd, visit: r.type === 'page' ? Math.max(0, r.visit - 1) : r.visit, ms: r.t - prevEnd });
    }
    const { seq: _seq, ...row } = r;
    out.push(row as StoryRow);
    prevEnd = Math.max(prevEnd ?? 0, r.type === 'burst' ? r.end : r.t);
  }

  const problems = out.filter(isProblem);
  for (const r of out) {
    const v = visits[r.visit];
    if (!v || r.visit < 0) continue;
    if (isProblem(r)) v.problems++;
    const names = r.type === 'event' ? [r.name] : r.type === 'click' || r.type === 'burst' ? r.events : [];
    for (const n of names) if (!v.tags.includes(n)) v.tags.push(n);
  }
  const first = evs.find((x) => isPage(x.e.name));
  return { visits, rows: out, problems, source: first ? sourceOf(first.p) : null };
}

export function isProblem(r: StoryRow): r is ProblemRow {
  return r.type === 'burst' || r.type === 'request' || r.type === 'error' || (r.type === 'click' && !!r.request);
}

/** Index of the last item with `t <= now` (items sorted by t), or -1. */
export function indexAt(items: readonly { t: number }[], now: number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (items[m].t <= now) lo = m + 1; else hi = m; }
  return lo - 1;
}

/** Click labels read by the player in the recorded page, matched to clicks by time (the two clocks differ by a few ms). */
export const LABEL_MATCH_MS = 300;
/**
 * The label closest in time to the first click that has one within LABEL_MATCH_MS (two clicks close together each get their own).
 * A closest label without text means a click on something without one: the neighbour's is not used for it.
 */
export function labelAt(labels: readonly { t: number; text: string }[], times: readonly number[]): string | null {
  for (const t of times) {
    let best: { t: number; text: string } | null = null;
    for (let k = indexAt(labels, t + LABEL_MATCH_MS); k >= 0 && labels[k].t >= t - LABEL_MATCH_MS; k--) {
      if (!best || Math.abs(labels[k].t - t) < Math.abs(best.t - t)) best = labels[k];
    }
    if (best?.text) return best.text;
  }
  return null;
}

/** Merges labels sent by the player (sorted by time, one per instant: a re-sent label replaces the older one). */
export function mergeLabels(cur: readonly { t: number; text: string }[], add: readonly { t: number; text: string }[]): { t: number; text: string }[] {
  const m = new Map<number, string>();
  for (const l of cur) m.set(l.t, l.text);
  for (const l of add) m.set(l.t, l.text);
  return [...m].map(([t, text]) => ({ t, text })).sort((a, b) => a.t - b.t);
}
