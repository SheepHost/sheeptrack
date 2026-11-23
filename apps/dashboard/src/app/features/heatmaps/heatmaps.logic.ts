export interface HeatPoint { x: number; y: number; count: number }
export interface Blob { x: number; y: number; w: number }

/** Click density -> drawable blobs: coordinates normalised to 0..1, weight on a log scale so a few hot spots do not hide the rest. */
export function blobs(points: HeatPoint[], grid: number): Blob[] {
  const max = Math.max(1, ...points.map((p) => p.count)), lm = Math.log1p(max);
  return points.map((p) => ({ x: (p.x + 0.5) / grid, y: (p.y + 0.5) / grid, w: Math.log1p(p.count) / lm }));
}

/**
 * What to send the sandboxed player for a heatmap background: the chunks up to `showSeq` (stored seqs, sent by position because the
 * player counts 0..N-1 and stored seqs can have gaps), the recorded URL as base for relative URLs, and the time to pause at.
 */
export function snapshotMeta(chunks: { seq: number; firstTs: string; lastTs: string }[], showSeq: number, showAt: string, base?: string) {
  const used = chunks.filter((c) => c.seq <= showSeq).sort((a, b) => a.seq - b.seq);
  const origin = used.length ? Date.parse(used[0].firstTs) : 0;
  const last = used.at(-1);
  return {
    seqs: used.map((c) => c.seq),
    meta: {
      totalChunks: used.length,
      durationMs: last ? Math.max(0, Date.parse(last.lastTs) - origin) : 0,
      chunks: used.map((c, i) => ({ seq: i, first_ts: Date.parse(c.firstTs), last_ts: Date.parse(c.lastTs) })),
      base: base && /^https?:\/\//i.test(base) ? base : undefined,
    },
    /** ms since the replay origin: the page once rendered (the player clamps it to the loaded data) */
    seekMs: last ? Math.max(0, Date.parse(showAt) - origin) : 0,
  };
}

/** Identity of a heatmap background (a refetch returns an equal but new object: compare keys, not objects). */
export const snapshotKey = (s: { sessionId: string; showSeq: number; showAt: string }): string => `${s.sessionId}/${s.showSeq}/${s.showAt}`;

/** Share of views that reached `pct` % of the page (linear lookup on the 5 % steps). */
export const reachedAt = (depth: { pct: number; share: number }[], pct: number): number => depth.find((d) => d.pct >= pct)?.share ?? 0;

/** Browser canvas limits: a side (Chrome, Firefox) and the total area (older iOS WebKit), in device pixels. */
export const MAX_CANVAS_SIDE = 16384;
export const MAX_CANVAS_AREA = 16_777_216;

/** Device pixel ratio to draw a w x h (CSS px) canvas with: the native one when it fits, reduced to stay under both limits otherwise. */
export function canvasDpr(w: number, h: number, native: number): number {
  return Math.min(native || 1, MAX_CANVAS_SIDE / w, MAX_CANVAS_SIDE / h, Math.sqrt(MAX_CANVAS_AREA / (w * h)));
}

/** Width (CSS px) of the blank sheet of a mobile heatmap: a phone-sized page, not one stretched to the stage. */
export const MOBILE_SHEET_WIDTH = 390;
