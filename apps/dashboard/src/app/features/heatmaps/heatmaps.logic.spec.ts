import { describe, expect, it } from 'vitest';
import { MAX_CANVAS_AREA, MAX_CANVAS_SIDE, blobs, canvasDpr, reachedAt, snapshotKey, snapshotMeta } from './heatmaps.logic';

describe('heatmaps.logic', () => {
  it('normalises blobs to the unit square with log weights', () => {
    const b = blobs([{ x: 0, y: 499, count: 100 }, { x: 250, y: 250, count: 1 }], 500);
    expect(b[0].w).toBe(1);
    expect(b[0].x).toBeCloseTo(0.001); expect(b[0].y).toBeCloseTo(0.999);
    expect(b[1].w).toBeCloseTo(Math.log1p(1) / Math.log1p(100));
  });
  it('loads the chunks up to the one to show, by position, and seeks to the rendered page', () => {
    // stored seqs with a gap (seq 1 lost): the player counts chunks 0..N-1
    const c = [0, 2, 3, 4].map((seq) => ({ seq, firstTs: new Date(1000 + seq * 5000).toISOString(), lastTs: new Date(5900 + seq * 5000).toISOString() }));
    const m = snapshotMeta(c, 3, new Date(17000).toISOString(), 'https://shop.example.com/pricing');
    expect(m.seqs).toEqual([0, 2, 3]);
    expect(m.meta.totalChunks).toBe(3);
    expect(m.meta.chunks.map((x) => x.seq)).toEqual([0, 1, 2]);
    expect(m.meta.base).toBe('https://shop.example.com/pricing');
    expect(m.seekMs).toBe(16000);
    expect(snapshotMeta(c, 0, new Date(1500).toISOString(), 'javascript:alert(1)').meta.base).toBeUndefined();
  });
  it('keys a snapshot by value, so a refetch of the same one keeps the page size the player reported', () => {
    const a = { sessionId: 's', seq: 0, showSeq: 1, showAt: '2026-11-18T08:58:47.784Z', url: '/p', href: 'https://x/p', pageViewAt: '' };
    expect(snapshotKey({ ...a })).toBe(snapshotKey(a));
    expect(snapshotKey({ ...a, showSeq: 2 })).not.toBe(snapshotKey(a));
  });
  it('reads scroll depth', () => {
    expect(reachedAt([{ pct: 0, share: 1 }, { pct: 50, share: 0.4 }, { pct: 100, share: 0.1 }], 50)).toBe(0.4);
  });

  it('keeps the native pixel ratio when the canvas fits, and caps both its side and its area otherwise', () => {
    expect(canvasDpr(800, 600, 2)).toBe(2);
    const dpr = canvasDpr(400, 6000, 3); // 1200 x 18000 at DPR 3: over the side and the area limits
    expect(400 * 6000 * dpr * dpr).toBeLessThanOrEqual(MAX_CANVAS_AREA + 1);
    expect(6000 * dpr).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(canvasDpr(10, 10, 0)).toBe(1);
  });
});
