export interface HeatPoint { x: number; y: number; count: number }
export interface Blob { x: number; y: number; w: number }

/** Click density -> drawable blobs: coordinates normalised to 0..1, weight on a log scale so a few hot spots do not hide the rest. */
export function blobs(points: HeatPoint[], grid: number): Blob[] {
  const max = Math.max(1, ...points.map((p) => p.count)), lm = Math.log1p(max);
  return points.map((p) => ({ x: (p.x + 0.5) / grid, y: (p.y + 0.5) / grid, w: Math.log1p(p.count) / lm }));
}

/** Meta for the sandboxed player: the chunks up to (and including) the one holding the FullSnapshot, times in epoch ms. */
export function snapshotMeta(chunks: { seq: number; firstTs: string; lastTs: string }[], seq: number) {
  const used = chunks.filter((c) => c.seq <= seq).sort((a, b) => a.seq - b.seq);
  const origin = used.length ? Date.parse(used[0].firstTs) : 0;
  const last = used.at(-1);
  return {
    seqs: used.map((c) => c.seq),
    meta: { totalChunks: seq + 1, durationMs: last ? Math.max(0, Date.parse(last.lastTs) - origin) : 0, chunks: used.map((c) => ({ seq: c.seq, first_ts: Date.parse(c.firstTs), last_ts: Date.parse(c.lastTs) })) },
    /** ms to seek to so the paused frame shows the snapshot chunk once applied */
    seekMs: last ? Math.max(0, Date.parse(last.firstTs) - origin + 100) : 0,
  };
}

/** Share of views that reached `pct` % of the page (linear lookup on the 5 % steps). */
export const reachedAt = (depth: { pct: number; share: number }[], pct: number): number => depth.find((d) => d.pct >= pct)?.share ?? 0;
