export interface HeatPoint { x: number; y: number; count: number }
/** A click spot: coordinates normalised to 0..1, `n` clicks. */
export interface Blob { x: number; y: number; n: number }

export const blobs = (points: HeatPoint[], grid: number): Blob[] => points.map((p) => ({ x: (p.x + 0.5) / grid, y: (p.y + 0.5) / grid, n: p.count }));

const MAX_SIDE = 480, MAX_CELLS = 1_500_000;
/** Cells of the density field for a w x h (CSS px) page: its proportions, 480 across at most, fewer on a very long page. */
export function heatSize(w: number, h: number): { w: number; h: number } {
  const k = Math.min(1, MAX_SIDE / w, Math.sqrt(MAX_CELLS / (w * h)));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * Click density per cell, 0..1 (1 = the hottest place of the page). Each click spreads over `radius` cells and neighbours add up; the
 * square root keeps a second hot spot visible next to a first one that is ten times busier.
 */
export function heatField(points: Blob[], w: number, h: number, radius: number): Float32Array {
  const f = new Float32Array(w * h), r = Math.ceil(radius);
  let max = 0;
  for (const p of points) {
    const cx = p.x * w, cy = p.y * h;
    for (let y = Math.max(0, Math.floor(cy) - r); y <= Math.min(h - 1, Math.floor(cy) + r); y++) {
      for (let x = Math.max(0, Math.floor(cx) - r); x <= Math.min(w - 1, Math.floor(cx) + r); x++) {
        const d = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) / (radius * radius);
        if (d >= 1) continue;
        const v = (f[y * w + x] += p.n * (1 - d) ** 2);
        if (v > max) max = v;
      }
    }
  }
  if (max > 0) for (let i = 0; i < f.length; i++) f[i] = Math.sqrt(f[i] / max);
  return f;
}

/** Colour scale of the density: few clicks to many. The legend of the page draws the same stops. */
export const HEAT_STOPS: readonly (readonly [number, readonly [number, number, number, number]])[] = [
  [0, [0, 163, 166, 0]], [0.25, [0, 163, 166, 0.45]], [0.6, [255, 196, 0, 0.55]], [1, [230, 40, 30, 0.68]],
];
/** RGBA, 0..255, of a density 0..1. */
export function heatColor(v: number): [number, number, number, number] {
  const x = Math.min(1, Math.max(0, v));
  const i = Math.max(1, HEAT_STOPS.findIndex(([at]) => at >= x)), [a, from] = HEAT_STOPS[i - 1], [b, to] = HEAT_STOPS[i], k = (x - a) / (b - a);
  const mix = (n: number) => from[n] + (to[n] - from[n]) * k;
  return [Math.round(mix(0)), Math.round(mix(1)), Math.round(mix(2)), Math.round(mix(3) * 255)];
}
export const HEAT_SCALE = `linear-gradient(90deg, ${HEAT_STOPS.slice(1).map(([, c]) => `rgb(${c.slice(0, 3).join(' ')})`).join(', ')})`;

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

/** Width (CSS px) of the blank sheet of a mobile heatmap: a phone-sized page, not one stretched to the stage. */
export const MOBILE_SHEET_WIDTH = 390;
