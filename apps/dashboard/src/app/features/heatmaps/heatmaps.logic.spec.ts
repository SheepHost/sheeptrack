import { describe, expect, it } from 'vitest';
import { blobs, heatColor, heatField, heatSize, reachedAt, snapshotKey, snapshotMeta } from './heatmaps.logic';

describe('heatmaps.logic', () => {
  it('normalises spots to the unit square and keeps their clicks', () => {
    const b = blobs([{ x: 0, y: 499, count: 100 }], 500);
    expect(b[0].x).toBeCloseTo(0.001); expect(b[0].y).toBeCloseTo(0.999); expect(b[0].n).toBe(100);
  });
  it('adds up clicks close together: two neighbours are hotter than one place alone', () => {
    const f = heatField([{ x: 0.2, y: 0.5, n: 5 }, { x: 0.21, y: 0.5, n: 5 }, { x: 0.8, y: 0.5, n: 5 }], 100, 100, 10);
    const at = (x: number, y: number) => f[y * 100 + x];
    expect(Math.max(...f)).toBe(1);
    expect(at(20, 50)).toBeGreaterThan(at(80, 50));
    expect(at(80, 50)).toBeGreaterThan(0.6);
    expect(at(50, 50)).toBe(0);
  });
  it('draws nothing without clicks, and spots on the very edge stay inside the page', () => {
    expect(Math.max(...heatField([], 10, 10, 4))).toBe(0);
    expect(Math.max(...heatField([{ x: 0, y: 0, n: 1 }, { x: 1, y: 1, n: 1 }], 10, 10, 4))).toBe(1);
  });
  it('goes from transparent to red, and stays see-through at its hottest', () => {
    expect(heatColor(0)[3]).toBe(0);
    expect(heatColor(1).slice(0, 3)).toEqual([230, 40, 30]);
    expect(heatColor(1)[3]).toBeLessThan(200);
    expect(heatColor(2)).toEqual(heatColor(1));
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

  it('keeps the proportions of the page, with a bounded number of cells on a very long one', () => {
    expect(heatSize(960, 480)).toEqual({ w: 480, h: 240 });
    expect(heatSize(300, 200)).toEqual({ w: 300, h: 200 });
    const long = heatSize(400, 60_000);
    expect(long.w * long.h).toBeLessThanOrEqual(1_510_000);
    expect(long.w).toBeGreaterThan(50);
  });
});
