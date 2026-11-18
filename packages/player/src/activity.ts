// User activity and page context derived from the recording. Pure functions: both engines feed them, main.ts uses them
// to skip inactivity, draw the activity density and show the current URL / viewport. Times are ms since the replay origin.

/** A stretch without any user interaction longer than this is inactive (PostHog uses the same order of magnitude). */
export const IDLE_GAP_MS = 5000;
/** When skipping, land this long before the next interaction so the viewer sees it coming. */
export const SKIP_LEAD_MS = 500;

export interface Range { start: number; end: number }
export interface Context { t: number; url?: string; w?: number; h?: number }

// rrweb EventType.Meta=4, IncrementalSnapshot=3. IncrementalSource: MouseMove=1, MouseInteraction=2, Scroll=3,
// ViewportResize=4, Input=5, TouchMove=6, MediaInteraction=7, Drag=12, Selection=14.
const USER_SOURCES = new Set([1, 2, 3, 4, 5, 6, 7, 12, 14]);

type RrEvent = { type?: number; timestamp?: number; data?: any };

/** Times of user interactions (pointer, click, scroll, input, touch, resize, navigation) in rrweb events. */
export function domActivity(events: unknown[], origin: number): number[] {
  const out: number[] = [];
  for (const e of events as RrEvent[]) {
    if (typeof e?.timestamp !== 'number') continue;
    if (e.type === 4 || (e.type === 3 && USER_SOURCES.has(e.data?.source))) out.push(e.timestamp - origin);
  }
  return out;
}

/** Times of user interactions in Android frames events: touches, screen changes, rotations. */
export function framesActivity(events: { ts: number; type: string }[], origin: number): number[] {
  return events.filter((e) => e.type === 'touch' || e.type === 'screen' || e.type === 'orientation').map((e) => e.ts - origin);
}

/**
 * Inactive stretches: the gaps longer than `gap` between consecutive interactions, the lead-in before the first one,
 * and, once every chunk is loaded (`complete`), the tail after the last one. `times` need not be sorted.
 */
export function inactiveRanges(times: number[], end: number, complete: boolean, gap = IDLE_GAP_MS): Range[] {
  const ts = [...times].filter(Number.isFinite).sort((a, b) => a - b);
  const out: Range[] = [];
  let prev = 0;
  for (const t of ts) {
    if (t - prev > gap) out.push({ start: prev, end: t });
    prev = Math.max(prev, t);
  }
  if (complete && end - prev > gap) out.push({ start: prev, end });
  return out;
}

/** Adds `r` to `list` (sorted, disjoint), merging the ranges it overlaps or touches. Returns a new list. */
export function addRange(list: Range[], r: Range): Range[] {
  if (!(r.end >= r.start)) return list;
  const out: Range[] = [];
  let cur = { ...r };
  for (const x of list) {
    if (x.end < cur.start || x.start > cur.end) out.push(x);
    else cur = { start: Math.min(cur.start, x.start), end: Math.max(cur.end, x.end) };
  }
  out.push(cur);
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Inactive stretches restricted to the data actually loaded: `covered` lists the time spans whose chunks have been
 * delivered (sorted, disjoint). Each span is examined on its own, so a range never crosses unloaded data (where user
 * activity is unknown). The tail after the last interaction of a span counts only for the span that reaches the end
 * of the recording (`finalEnd`, when the last chunk is loaded).
 */
export function loadedInactiveRanges(times: number[], covered: Range[], finalEnd?: number, gap = IDLE_GAP_MS): Range[] {
  const ts = [...times].filter(Number.isFinite).sort((a, b) => a - b);
  const out: Range[] = [];
  let i = 0;
  for (const c of covered) {
    while (i < ts.length && ts[i] < c.start) i++;
    let prev = c.start;
    for (; i < ts.length && ts[i] <= c.end; i++) {
      if (ts[i] - prev > gap) out.push({ start: prev, end: ts[i] });
      prev = Math.max(prev, ts[i]);
    }
    if (finalEnd !== undefined && c.end >= finalEnd && c.end - prev > gap) out.push({ start: prev, end: c.end });
  }
  return out;
}

/** The inactive range containing `t` (start inclusive, end exclusive), or undefined. `ranges` are sorted. */
export function rangeAt(ranges: Range[], t: number): Range | undefined {
  let lo = 0, hi = ranges.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (ranges[m].end <= t) lo = m + 1; else hi = m; }
  const r = ranges[lo];
  return r && r.start <= t && t < r.end ? r : undefined;
}

/**
 * Where to jump when playback at `t` is inside an inactive range, or null to keep playing.
 * Lands SKIP_LEAD_MS before the next interaction (or on the end of the replay for the tail) and never moves backwards.
 */
export function skipTarget(ranges: Range[], t: number, end: number): number | null {
  const r = rangeAt(ranges, t);
  if (!r) return null;
  const to = r.end >= end ? end : r.end - SKIP_LEAD_MS;
  return to - t > SKIP_LEAD_MS ? to : null;
}

/** Interaction counts per bucket over [0, total], normalised to 0..1 (for the density graph). */
export function density(times: number[], total: number, buckets: number): number[] {
  const out = new Array<number>(buckets).fill(0);
  if (!(total > 0) || buckets <= 0) return out;
  for (const t of times) if (t >= 0 && t <= total) out[Math.min(buckets - 1, Math.floor((t / total) * buckets))]++;
  const max = Math.max(...out);
  // sqrt: a burst of mouse moves would otherwise flatten every other bucket
  return max ? out.map((n) => Math.sqrt(n / max)) : out;
}

/** Resolves a recorded href (possibly relative) against the recorded page; anything but http(s) is dropped. */
function absUrl(href: unknown, base?: string): string | undefined {
  if (typeof href !== 'string' || !href) return undefined;
  try {
    const u = new URL(href, base ?? 'http://unknown.invalid');
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return base || /^https?:\/\//i.test(href) ? u.href : u.pathname + u.search + u.hash;
  } catch { return undefined; }
}

/** URL and viewport changes in rrweb events: Meta (navigation) and ViewportResize. */
export function domContext(events: unknown[], origin: number, base?: string): Context[] {
  const out: Context[] = [];
  for (const e of events as RrEvent[]) {
    if (typeof e?.timestamp !== 'number') continue;
    const t = e.timestamp - origin, d = e.data ?? {};
    if (e.type === 4) out.push({ t, url: absUrl(d.href, base), w: num(d.width), h: num(d.height) });
    else if (e.type === 3 && d.source === 4) out.push({ t, w: num(d.width), h: num(d.height) });
  }
  return out;
}

/** Screen changes in Android frames events (the frame size gives the viewport). */
export function framesContext(events: { ts: number; type: string; data: Record<string, unknown> }[], origin: number): Context[] {
  const out: Context[] = [];
  for (const e of events) {
    if (e.type !== 'screen') continue;
    const name = [e.data.name, e.data.screen, e.data.title].find((v): v is string => typeof v === 'string' && v.length > 0);
    if (name) out.push({ t: e.ts - origin, url: name.slice(0, 500) });
  }
  return out;
}

/** Latest URL and viewport known at `t` (each field from the most recent event that carried it). `list` is sorted. */
export function contextAt(list: Context[], t: number): { url?: string; w?: number; h?: number } {
  let url: string | undefined, w: number | undefined, h: number | undefined, navigated = false;
  for (const c of list) {
    if (c.t > t) break;
    // A navigation carries `url` even when it has no usable value (it clears the shown URL); a resize has no `url` key.
    if ('url' in c) { url = c.url; navigated = true; }
    if (c.w !== undefined && c.h !== undefined) { w = c.w; h = c.h; }
  }
  // Before the first navigation, show the first known page rather than nothing.
  if (!navigated) url = list.find((c) => c.url !== undefined)?.url;
  if (w === undefined) { const f = list.find((c) => c.w !== undefined && c.h !== undefined); w = f?.w; h = f?.h; }
  return { url, w, h };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
