import { describe, expect, it } from 'vitest';
import { bucketUnit, deltaPct, previousBounds, rangeBounds, toParams } from './api-observe';

describe('api-observe helpers', () => {
  const now = new Date('2026-10-25T12:00:00Z');
  it('maps presets to [now - span, now]', () => {
    const b = rangeBounds({ range: '24h', from: null, to: null }, now);
    expect(b.to).toEqual(now);
    expect(b.to.getTime() - b.from.getTime()).toBe(86400_000);
  });
  it('custom range covers whole days, end inclusive', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-01', to: '2026-10-03' }, now);
    expect(b.to.getTime() - b.from.getTime()).toBe(3 * 86400_000);
  });
  it('swaps a reversed custom range instead of dropping it', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-05', to: '2026-10-01' }, now);
    expect(b).toEqual(rangeBounds({ range: 'custom', from: '2026-10-01', to: '2026-10-05' }, now));
    expect(b.to.getTime() - b.from.getTime()).toBe(5 * 86400_000);
  });
  it('a single-day custom range (from = to) covers that one day', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-03', to: '2026-10-03' }, now);
    expect(b.to.getTime() - b.from.getTime()).toBe(86400_000);
  });
  it('custom with only `from` runs up to now; without a usable from or with an invalid date it shows 7d', () => {
    expect(rangeBounds({ range: 'custom', from: '2026-10-20', to: null }, now)).toEqual({ from: new Date('2026-10-20T00:00:00'), to: now });
    const future = rangeBounds({ range: 'custom', from: '2026-10-30', to: null }, now);
    expect(future.to.getTime() - future.from.getTime()).toBe(86400_000); // a future `from` never gives inverted bounds
    for (const f of [{ from: null, to: '2026-10-01' }, { from: null, to: null }, { from: 'nope', to: null }, { from: '2026-10-01', to: 'nope' }]) {
      const b = rangeBounds({ range: 'custom', ...f }, now);
      expect(b.to).toEqual(now);
      expect(b.to.getTime() - b.from.getTime()).toBe(7 * 86400_000);
    }
  });
  it('previous period has the same length and ends where the current one starts', () => {
    const b = rangeBounds({ range: '7d', from: null, to: null }, now), p = previousBounds(b);
    expect(p.to).toEqual(b.from);
    expect(p.to.getTime() - p.from.getTime()).toBe(b.to.getTime() - b.from.getTime());
  });
  it('picks hourly buckets up to 2 days', () => {
    expect(bucketUnit(rangeBounds({ range: '24h', from: null, to: null }, now))).toBe('hour');
    expect(bucketUnit(rangeBounds({ range: '7d', from: null, to: null }, now))).toBe('day');
  });
  it('deltaPct needs a non-zero baseline', () => {
    expect(deltaPct(150, 100)).toBe(50);
    expect(deltaPct(5, 0)).toBeNull();
  });
  it('toParams drops empty values', () => {
    expect(toParams({ a: 'x', b: '', c: null, d: 0 }).toString()).toBe('a=x&d=0');
  });
});
