import { describe, expect, it } from 'vitest';
import { addRange, contextAt, density, domActivity, domContext, IDLE_GAP_MS, inactiveRanges, loadedInactiveRanges, rangeAt, SKIP_LEAD_MS, skipTarget } from './activity.js';

describe('inactiveRanges', () => {
  it('finds the gaps longer than the threshold, the lead-in and (once complete) the tail', () => {
    const times = [8000, 9000, 10000, 30000, 31000];
    expect(inactiveRanges(times, 60000, false)).toEqual([{ start: 0, end: 8000 }, { start: 10000, end: 30000 }]);
    expect(inactiveRanges(times, 60000, true)).toEqual([{ start: 0, end: 8000 }, { start: 10000, end: 30000 }, { start: 31000, end: 60000 }]);
  });

  it('ignores gaps up to the threshold, handles unsorted and duplicate input', () => {
    expect(inactiveRanges([IDLE_GAP_MS, 2 * IDLE_GAP_MS, 2 * IDLE_GAP_MS], 2 * IDLE_GAP_MS, true)).toEqual([]);
    expect(inactiveRanges([20000, 1000, 1000, NaN], 21000, true)).toEqual([{ start: 1000, end: 20000 }]);
  });

  it('treats a session without any interaction as one inactive stretch once complete', () => {
    expect(inactiveRanges([], 12000, false)).toEqual([]);
    expect(inactiveRanges([], 12000, true)).toEqual([{ start: 0, end: 12000 }]);
  });
});

describe('loaded coverage', () => {
  it('merges loaded spans', () => {
    let c = addRange([], { start: 120_000, end: 130_000 });
    c = addRange(c, { start: 0, end: 10_000 });
    expect(c).toEqual([{ start: 0, end: 10_000 }, { start: 120_000, end: 130_000 }]);
    c = addRange(c, { start: 10_000, end: 20_000 });
    expect(c).toEqual([{ start: 0, end: 20_000 }, { start: 120_000, end: 130_000 }]);
  });

  it('never builds an inactive range across unloaded data', () => {
    // Activity at 2 s (chunk 0) and 122 s (checkpoint chunk 12): chunks 1..11 are not loaded, activity there is unknown.
    const covered = [{ start: 0, end: 10_000 }, { start: 120_000, end: 130_000 }];
    const ranges = loadedInactiveRanges([2000, 122_000], covered);
    expect(ranges).toEqual([]);
    expect(skipTarget(ranges, 5000, 130_000)).toBeNull();
    // Once chunks 1..11 arrive (no activity in them), the stretch is known and skippable.
    const full = loadedInactiveRanges([2000, 122_000], addRange(covered, { start: 10_000, end: 120_000 }));
    expect(full).toEqual([{ start: 2000, end: 122_000 }]);
    expect(skipTarget(full, 5000, 130_000)).toBe(122_000 - SKIP_LEAD_MS);
  });

  it('keeps the lead-in of a span, and the tail only for the span reaching the end of the recording', () => {
    const covered = [{ start: 0, end: 10_000 }, { start: 120_000, end: 150_000 }];
    expect(loadedInactiveRanges([9000, 135_000], covered)).toEqual([{ start: 0, end: 9000 }, { start: 120_000, end: 135_000 }]);
    expect(loadedInactiveRanges([9000, 135_000], covered, 150_000)).toEqual([{ start: 0, end: 9000 }, { start: 120_000, end: 135_000 }, { start: 135_000, end: 150_000 }]);
    // Same result as inactiveRanges when everything is loaded.
    expect(loadedInactiveRanges([8000, 9000, 10000, 30000, 31000], [{ start: 0, end: 60000 }], 60000)).toEqual(inactiveRanges([8000, 9000, 10000, 30000, 31000], 60000, true));
  });
});

describe('skipping', () => {
  const ranges = [{ start: 0, end: 8000 }, { start: 10000, end: 30000 }, { start: 31000, end: 60000 }];

  it('locates the range around a time (end exclusive)', () => {
    expect(rangeAt(ranges, 0)).toBe(ranges[0]);
    expect(rangeAt(ranges, 9000)).toBeUndefined();
    expect(rangeAt(ranges, 10000)).toBe(ranges[1]);
    expect(rangeAt(ranges, 30000)).toBeUndefined();
    expect(rangeAt([], 5)).toBeUndefined();
  });

  it('jumps just before the next interaction, or to the end for the tail', () => {
    expect(skipTarget(ranges, 12000, 60000)).toBe(30000 - SKIP_LEAD_MS);
    expect(skipTarget(ranges, 40000, 60000)).toBe(60000);
    expect(skipTarget(ranges, 9000, 60000)).toBeNull(); // active
    expect(skipTarget(ranges, 29700, 60000)).toBeNull(); // already in the lead-in: never jump backwards
  });
});

describe('rrweb activity and context', () => {
  const ev = (timestamp: number, type: number, data: unknown = {}) => ({ timestamp, type, data });
  const events = [
    ev(1000, 4, { href: '/admin?x=1', width: 1280, height: 720 }),
    ev(1001, 2), // full snapshot: not an interaction
    ev(1500, 3, { source: 0 }), // DOM mutation: not an interaction
    ev(2000, 3, { source: 1 }), // mouse move
    ev(3000, 3, { source: 2, type: 2 }), // click
    ev(4000, 3, { source: 3 }), // scroll
    ev(5000, 3, { source: 5 }), // input
    ev(6000, 3, { source: 6 }), // touch move
    ev(7000, 3, { source: 4, width: 800, height: 600 }), // viewport resize
    ev(8000, 5, { tag: '$network' }), // custom event: not an interaction
    ev(9000, 4, { href: 'javascript:alert(1)', width: 800, height: 600 }),
  ];

  it('keeps only user interactions and navigations', () => {
    expect(domActivity(events, 1000)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 8000]);
  });

  it('tracks the URL (resolved against the recorded page, never a script URL) and the viewport', () => {
    const ctx = domContext(events, 1000, 'https://shop.example/home');
    expect(ctx).toEqual([
      { t: 0, url: 'https://shop.example/admin?x=1', w: 1280, h: 720 },
      { t: 6000, w: 800, h: 600 },
      { t: 8000, url: undefined, w: 800, h: 600 },
    ]);
    expect(contextAt(ctx, 500)).toEqual({ url: 'https://shop.example/admin?x=1', w: 1280, h: 720 });
    expect(contextAt(ctx, 6500)).toEqual({ url: 'https://shop.example/admin?x=1', w: 800, h: 600 });
    expect(contextAt([], 0)).toEqual({ url: undefined, w: undefined, h: undefined });
    expect(contextAt(ctx, 8500)).toEqual({ url: undefined, w: 800, h: 600 }); // navigation without a usable URL clears it
    expect(contextAt(ctx, -1).url).toBe('https://shop.example/admin?x=1'); // before the first navigation: first known page
    expect(domContext([ev(0, 4, { href: '/a' })], 0)[0].url).toBe('/a'); // no base: keep the path
  });
});

describe('density', () => {
  it('buckets interactions over the session, normalised to 0..1', () => {
    const d = density([0, 100, 200, 300, 900], 1000, 4);
    expect(d).toHaveLength(4);
    expect(d[0]).toBe(1);
    expect(d[1]).toBeCloseTo(Math.sqrt(1 / 3)); // 300 falls in [250, 500)
    expect(d[2]).toBe(0);
    expect(d[3]).toBeCloseTo(Math.sqrt(1 / 3));
    expect(density([1], 0, 3)).toEqual([0, 0, 0]);
  });
});
