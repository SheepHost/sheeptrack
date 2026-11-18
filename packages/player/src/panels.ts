import type { ConsoleEntry, NetworkEntry } from './messages.js';

export type Level = ConsoleEntry['level'];

/** A failed request: HTTP error or no response at all (network error, CORS, abort). */
export const isFailed = (n: Pick<NetworkEntry, 'status'>) => n.status >= 400 || n.status === 0;

/** Request start: the SDK records a request when it completes, so `t` is its end and the duration goes backwards. */
export const reqStart = (n: NetworkEntry) => Math.max(0, n.t - (n.durationMs ?? 0));

export interface NetFilter { text: string; errorsOnly: boolean }
export interface ConFilter { text: string; levels: ReadonlySet<Level> }

const has = (hay: string, needle: string) => !needle || hay.toLowerCase().includes(needle.toLowerCase());

export function filterNetwork(items: NetworkEntry[], f: NetFilter): NetworkEntry[] {
  const q = f.text.trim();
  return items.filter((n) => (!f.errorsOnly || isFailed(n)) && has(`${n.method} ${n.url} ${n.status}`, q));
}

export function filterConsole(items: ConsoleEntry[], f: ConFilter): ConsoleEntry[] {
  const q = f.text.trim();
  return items.filter((c) => f.levels.has(c.level) && has(c.text, q));
}

export interface WaterfallRow { entry: NetworkEntry; start: number; end: number; left: number; width: number }
export interface Waterfall { from: number; to: number; rows: WaterfallRow[] }

/**
 * Waterfall layout: each request becomes a bar positioned in time, as fractions (0..1) of the window spanned by the
 * listed requests. A request of unknown or zero duration still gets a visible sliver (`minWidth`).
 */
export function waterfall(items: NetworkEntry[], minWidth = 0.004): Waterfall {
  const spans = items.map((entry) => ({ entry, start: reqStart(entry), end: Math.max(reqStart(entry), entry.t) })).sort((a, b) => a.start - b.start);
  if (!spans.length) return { from: 0, to: 0, rows: [] };
  // Loops, not spreads: the network list comes from the parent and can exceed the engine's argument limit.
  const from = spans[0].start; // sorted by start
  let to = spans[0].end;
  for (const s of spans) if (s.end > to) to = s.end;
  const span = to - from || 1;
  return {
    from, to,
    rows: spans.map((s) => {
      const left = Math.min(1 - minWidth, (s.start - from) / span);
      return { ...s, left, width: Math.min(1 - left, Math.max(minWidth, (s.end - s.start) / span)) };
    }),
  };
}

/** Human-readable byte size. */
export function fmtSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const fmtMs = (ms: number | undefined) => (ms === undefined ? '' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
