import { globToRegex } from '../analytics/sql/common.js';

/**
 * Heatmap page pattern -> regex on the stored path (st_url_path: no origin, query or fragment).
 * People paste what their browser shows: a full URL, a query string, a hash or a trailing slash. All of them must still match
 * the stored path, and "/pricing" and "/pricing/" are the same page.
 */
export function heatPathRegex(pattern: string): string {
  const t = pattern.trim(), url = /^[a-z][a-z0-9+.-]*:\/\//i.test(t);
  if (!url && !t.startsWith('/')) return globToRegex(t); // mobile screen name ("Checkout"), stored as is
  let p = t.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').replace(/[?#].*$/, '');
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && !p.endsWith('**')) p = p.replace(/\/+$/, '') || '/';
  if (p === '/') return '^/$';
  // "/docs/**" is the subtree: /docs and /docs/ themselves too, not /docs-old.
  if (p.endsWith('/**') && p.length > 3) return `${globToRegex(p.slice(0, -3)).slice(0, -1)}(/.*)?$`;
  return p.endsWith('**') ? globToRegex(p) : `${globToRegex(p).slice(0, -1)}/?$`;
}

export interface ChunkRef { seq: number; firstTs: Date }

/**
 * Chunks to look in for the rrweb FullSnapshot of a page viewed at `at` (epoch ms) and left at `until` (next page view of the
 * session, null = never). Newest chunk started at or before the page view first, then older ones (an SPA keeps the snapshot of
 * an earlier page and mutates it), then the chunks recorded during the page view: the recorder is loaded lazily, so on a landing
 * page the first chunk always starts after the $pageview event.
 */
export function snapshotCandidates(chunks: ChunkRef[], at: number, until: number | null, max = 6): number[] {
  const i = chunks.findLastIndex((c) => c.firstTs.getTime() <= at);
  const out: number[] = [];
  for (let k = i; k >= 0 && i - k < max; k--) out.push(k);
  for (let k = i + 1; k < chunks.length && k - i <= max && (until === null || chunks[k].firstTs.getTime() < until); k++) out.push(k);
  return out;
}

/** Settle time after the page view / snapshot: SPA routes render after pushState, images and fonts after the snapshot. */
export const SHOW_DELAY_MS = 1000;

/**
 * Moment of the replay to show under the heatmap: the page once rendered (snapshot applied, page view done, SHOW_DELAY_MS later),
 * never past the next page view. `showSeq` is the last chunk to load to reach it.
 */
export function showTarget(chunks: ChunkRef[], snapIndex: number, snapTs: number, at: number, until: number | null) {
  const from = Math.max(at, snapTs);
  const showAt = until === null ? from + SHOW_DELAY_MS : Math.max(from, Math.min(from + SHOW_DELAY_MS, until - 1));
  let k = snapIndex;
  while (k + 1 < chunks.length && chunks[k + 1].firstTs.getTime() <= showAt) k++;
  return { showSeq: chunks[k].seq, showAt };
}
