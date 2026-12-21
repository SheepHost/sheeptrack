import { describe, expect, it } from 'vitest';
import { inTimezone } from '../testing/tz';
import { bucketUnit, deltaPct, previousBounds, rangeBounds, toParams } from './api-observe';

const H = 3600_000;

describe('api-observe helpers', () => {
  const now = new Date('2026-10-25T12:00:00Z');
  it('maps presets to [now - span, now]', () => {
    const b = rangeBounds({ range: '24h', from: null, to: null }, now);
    expect(b.to).toEqual(now);
    expect(b.to.getTime() - b.from.getTime()).toBe(86400_000);
  });
  it('custom range covers whole local days, end inclusive', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-01', to: '2026-10-03' }, now);
    expect(b.from).toEqual(new Date(2026, 9, 1));
    expect(b.to).toEqual(new Date(2026, 9, 4));
  });
  it('a custom range ends at the next local midnight, also when the clocks change (23 h and 25 h days)', () => {
    inTimezone('Europe/Paris', () => {
      // 2026-10-25: the clocks go back, the day lasts 25 h. The old "+24 h" ended at 23:00 the same evening.
      const autumn = rangeBounds({ range: 'custom', from: '2026-10-25', to: '2026-10-25' }, now);
      expect([autumn.from.toISOString(), autumn.to.toISOString()]).toEqual(['2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z']);
      expect(autumn.to.getTime() - autumn.from.getTime()).toBe(25 * H);
      // 2026-03-29: the clocks go forward, the day lasts 23 h. The old "+24 h" ended at 01:00 the next day.
      const spring = rangeBounds({ range: 'custom', from: '2026-03-29', to: '2026-03-29' }, now);
      expect([spring.from.toISOString(), spring.to.toISOString()]).toEqual(['2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z']);
      expect(spring.to.getTime() - spring.from.getTime()).toBe(23 * H);
      // a range that crosses the change keeps whole days at both ends
      const across = rangeBounds({ range: 'custom', from: '2026-10-24', to: '2026-10-26' }, now);
      expect([across.from.toISOString(), across.to.toISOString()]).toEqual(['2026-10-23T22:00:00.000Z', '2026-10-26T23:00:00.000Z']);
    });
    inTimezone('UTC', () => {
      const b = rangeBounds({ range: 'custom', from: '2026-10-25', to: '2026-10-25' }, now);
      expect([b.from.toISOString(), b.to.toISOString()]).toEqual(['2026-10-25T00:00:00.000Z', '2026-10-26T00:00:00.000Z']);
    });
  });
  it('maps every preset to a window that ends now: rolling hours, or whole days with today, and picks the bucket from the length', () => {
    const expected = { '1h': ['2026-10-25T11:00:00.000Z', 'hour'], '24h': ['2026-10-24T12:00:00.000Z', 'hour'], '7d': ['2026-10-19T00:00:00.000Z', 'day'], '30d': ['2026-09-26T00:00:00.000Z', 'day'], '90d': ['2026-07-28T00:00:00.000Z', 'day'] } as const;
    for (const [range, [from, unit]] of Object.entries(expected)) {
      const b = rangeBounds({ range: range as never, from: null, to: null }, now, 'UTC');
      expect([range, b.from.toISOString(), b.to.toISOString(), bucketUnit(b)]).toEqual([range, from, now.toISOString(), unit]);
    }
  });
  it('days are those of the project, whatever the zone of the browser', () => {
    for (const browser of ['Asia/Tokyo', 'America/New_York', 'UTC']) {
      inTimezone(browser, () => {
        const at = new Date('2026-12-20T23:30:00Z'); // the 21st in Paris, still the 20th in New York
        const from = (range: string, tz: string, a: string | null = null, b: string | null = null) => { const r = rangeBounds({ range: range as never, from: a, to: b }, at, tz); return [r.from.toISOString(), r.to.toISOString()]; };
        expect(from('7d', 'Europe/Paris')).toEqual(['2026-12-14T23:00:00.000Z', at.toISOString()]);
        expect(from('7d', 'America/New_York')).toEqual(['2026-12-14T05:00:00.000Z', at.toISOString()]);
        expect(from('custom', 'Europe/Paris', '2026-12-10', '2026-12-10')).toEqual(['2026-12-09T23:00:00.000Z', '2026-12-10T23:00:00.000Z']);
        // summer time on the first day, winter time on the last
        expect(rangeBounds({ range: '7d', from: null, to: null }, new Date('2026-10-28T12:00:00Z'), 'Europe/Paris').from.toISOString()).toBe('2026-10-21T22:00:00.000Z');
      });
    }
  });
  it('switches from hourly to daily buckets just above 48 h (one hour of tolerance for the DST day)', () => {
    const at = (ms: number) => ({ from: new Date(now.getTime() - ms), to: now });
    expect(bucketUnit(at(48 * H))).toBe('hour');
    expect(bucketUnit(at(49 * H))).toBe('hour');
    expect(bucketUnit(at(49 * H + 1))).toBe('day');
    // two custom days across the autumn change last 49 h: still hourly; three days are daily
    inTimezone('Europe/Paris', () => {
      expect(bucketUnit(rangeBounds({ range: 'custom', from: '2026-10-24', to: '2026-10-25' }, now))).toBe('hour');
      expect(bucketUnit(rangeBounds({ range: 'custom', from: '2026-10-24', to: '2026-10-26' }, now))).toBe('day');
    });
    inTimezone('UTC', () => expect(bucketUnit(rangeBounds({ range: 'custom', from: '2026-10-01', to: '2026-10-02' }, now))).toBe('hour'));
  });
  it('swaps a reversed custom range instead of dropping it', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-05', to: '2026-10-01' }, now);
    expect(b).toEqual(rangeBounds({ range: 'custom', from: '2026-10-01', to: '2026-10-05' }, now));
    expect(b.to.getTime() - b.from.getTime()).toBe(5 * 86400_000);
  });
  it('a custom range with a day that does not exist shows the default 7 days instead of rolling over', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-02-31', to: '2026-03-02' }, now);
    expect(b).toEqual(rangeBounds({ range: '7d', from: null, to: null }, now));
  });
  it('a single-day custom range (from = to) covers that one day', () => {
    const b = rangeBounds({ range: 'custom', from: '2026-10-03', to: '2026-10-03' }, now);
    expect(b.to.getTime() - b.from.getTime()).toBe(86400_000);
  });
  it('custom with only `from` runs up to now; without a usable from or with an invalid date it shows 7d', () => {
    expect(rangeBounds({ range: 'custom', from: '2026-10-20', to: null }, now)).toEqual({ from: new Date(2026, 9, 20), to: now });
    const future = rangeBounds({ range: 'custom', from: '2026-10-30', to: null }, now);
    expect(future.to.getTime() - future.from.getTime()).toBe(86400_000); // a future `from` never gives inverted bounds
    for (const f of [{ from: null, to: '2026-10-01' }, { from: null, to: null }, { from: 'nope', to: null }, { from: '2026-10-01', to: 'nope' }]) {
      const b = rangeBounds({ range: 'custom', ...f }, now);
      expect(b.to).toEqual(now);
      expect(b).toEqual(rangeBounds({ range: '7d', from: null, to: null }, now));
    }
  });
  it('previous period: the same days shifted back, up to the same time while the period runs (same cases as previousPeriod on the server)', () => {
    const prev = (from: string, to: string) => { const p = previousBounds({ from: new Date(from), to: new Date(to) }, 'Europe/Paris'); return [p.from.toISOString(), p.to.toISOString()]; };
    expect(prev('2026-12-14T23:00:00.000Z', '2026-12-21T12:00:00.000Z')).toEqual(['2026-12-07T23:00:00.000Z', '2026-12-14T12:00:00.000Z']);
    expect(prev('2026-10-21T22:00:00.000Z', '2026-10-28T12:00:00.000Z')).toEqual(['2026-10-14T22:00:00.000Z', '2026-10-21T11:00:00.000Z']);
    expect(prev('2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z')).toEqual(['2026-10-23T22:00:00.000Z', '2026-10-24T22:00:00.000Z']);
    expect(prev('2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z')).toEqual(['2026-03-27T23:00:00.000Z', '2026-03-28T23:00:00.000Z']);
    expect(prev('2026-12-20T12:00:00.000Z', '2026-12-21T12:00:00.000Z')).toEqual(['2026-12-19T12:00:00.000Z', '2026-12-20T12:00:00.000Z']);
    expect(prev('2026-12-20T23:00:00.000Z', '2026-12-21T00:00:00.000Z')).toEqual(['2026-12-20T22:00:00.000Z', '2026-12-20T23:00:00.000Z']);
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
