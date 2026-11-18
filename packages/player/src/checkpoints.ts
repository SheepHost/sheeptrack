import type { LoadMeta } from './messages.js';

type Index = NonNullable<LoadMeta['chunks']>;

/** Position of the chunk holding `to` (ms since the replay origin): the last one starting at or before it. */
export function chunkAt(chunks: Index, to: number): number {
  const origin = chunks[0]?.first_ts ?? 0;
  let k = 0;
  for (let i = 1; i < chunks.length && chunks[i].first_ts - origin <= to; i++) k = i;
  return k;
}

/** Last checkpoint at or before position `k`: a chunk playback can start from. Position 0 always is one. */
export function checkpointAt(chunks: Index, k: number): number {
  for (let i = Math.min(k, chunks.length - 1); i > 0; i--) if (chunks[i].checkpoint) return i;
  return 0;
}

/**
 * Where to (re)start the engine to show `to`, or null to keep the current one. The engine holds positions base..next-1.
 * Restart when the target is before what the engine holds, or when a checkpoint after the loaded data is closer to the target
 * than continuing from `next`, which would download and replay every chunk in between.
 */
export function restartAt(chunks: Index | undefined, to: number, base: number, next: number): number | null {
  if (!chunks?.length) return null;
  const k = chunkAt(chunks, to);
  if (k < base) return checkpointAt(chunks, k);
  if (k < next) return null;
  const cp = checkpointAt(chunks, k);
  return cp > next ? cp : null;
}
