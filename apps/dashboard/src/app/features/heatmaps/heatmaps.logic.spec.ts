import { describe, expect, it } from 'vitest';
import { blobs, reachedAt, snapshotMeta } from './heatmaps.logic';

describe('heatmaps.logic', () => {
  it('normalises blobs to the unit square with log weights', () => {
    const b = blobs([{ x: 0, y: 499, count: 100 }, { x: 250, y: 250, count: 1 }], 500);
    expect(b[0].w).toBe(1);
    expect(b[0].x).toBeCloseTo(0.001); expect(b[0].y).toBeCloseTo(0.999);
    expect(b[1].w).toBeCloseTo(Math.log1p(1) / Math.log1p(100));
  });
  it('limits snapshot chunks to those up to the snapshot and seeks inside the last one', () => {
    const c = [0, 1, 2, 3].map((seq) => ({ seq, firstTs: new Date(1000 + seq * 5000).toISOString(), lastTs: new Date(5900 + seq * 5000).toISOString() }));
    const m = snapshotMeta(c, 2);
    expect(m.seqs).toEqual([0, 1, 2]);
    expect(m.meta.totalChunks).toBe(3);
    expect(m.seekMs).toBe(10100);
  });
  it('reads scroll depth', () => {
    expect(reachedAt([{ pct: 0, share: 1 }, { pct: 50, share: 0.4 }, { pct: 100, share: 0.1 }], 50)).toBe(0.4);
  });
});
