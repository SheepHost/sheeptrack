import { describe, expect, it } from 'vitest';
import { inTimezone } from '../testing/tz';
import { rangeDates, toQueryFilters } from './api-analytics';
import { rangeBounds } from './api-observe';

const NOW = new Date('2026-10-25T12:00:00Z');
const f = (range: string, from: string | null = null, to: string | null = null) => ({ range: range as never, from, to, env: null, version: null });

describe('toQueryFilters', () => {
  it('maps relative ranges to lastDays and carries env/version', () => {
    expect(toQueryFilters({ ...f('30d'), env: 'prod', version: '1.2' })).toEqual({ lastDays: 30, environment: 'prod', appVersion: '1.2' });
    expect(toQueryFilters(f('24h'))).toEqual({ lastDays: 1 });
    expect(toQueryFilters({ ...f('24h'), cohort: 'a', notCohort: 'b' })).toEqual({ lastDays: 1, cohortIds: ['a'], excludeCohortIds: ['b'] });
  });
  it('keeps 1h relative (lastHours) and makes custom dateTo exclusive', () => {
    expect(toQueryFilters(f('1h'))).toEqual({ lastHours: 1 });
    inTimezone('UTC', () => expect(toQueryFilters(f('custom', '2026-10-01', '2026-10-03'))).toEqual({ dateFrom: '2026-10-01T00:00:00.000Z', dateTo: '2026-10-04T00:00:00.000Z' }));
  });
  it('reads custom days as local days (the bounds the other views show), ends at the next local midnight', () => {
    inTimezone('Europe/Paris', () => {
      expect(toQueryFilters(f('custom', '2026-10-25', '2026-10-25'))).toEqual({ dateFrom: '2026-10-24T22:00:00.000Z', dateTo: '2026-10-25T23:00:00.000Z' });
      expect(toQueryFilters(f('custom', '2026-03-29', '2026-03-29'))).toEqual({ dateFrom: '2026-03-28T23:00:00.000Z', dateTo: '2026-03-29T22:00:00.000Z' });
      expect(toQueryFilters(f('custom', '2026-10-20', null))).toEqual({ dateFrom: '2026-10-19T22:00:00.000Z' }); // open-ended
    });
  });
  it('asks the server for exactly the window the screens show (same bounds in every zone)', () => {
    for (const tz of ['Europe/Paris', 'UTC', 'America/New_York', 'Pacific/Auckland']) {
      inTimezone(tz, () => {
        for (const [from, to] of [['2026-10-01', '2026-10-03'], ['2026-10-25', '2026-10-25'], ['2026-03-29', '2026-03-31'], ['2026-04-05', '2026-04-05'], ['2026-09-27', '2026-09-27']]) {
          const b = rangeBounds({ range: 'custom', from, to }, NOW), q = toQueryFilters(f('custom', from, to));
          expect([tz, from, q.dateFrom, q.dateTo]).toEqual([tz, from, b.from.toISOString(), b.to.toISOString()]);
        }
      });
    }
  });
  it('custom days are days of the project when its zone is given', () => {
    inTimezone('Asia/Tokyo', () => expect(toQueryFilters(f('custom', '2026-12-10', '2026-12-11'), 'America/New_York')).toEqual({ dateFrom: '2026-12-10T05:00:00.000Z', dateTo: '2026-12-12T05:00:00.000Z' }));
  });
  it('puts reversed custom bounds in order and never throws on an invalid date', () => {
    inTimezone('UTC', () => {
      expect(toQueryFilters(f('custom', '2026-10-03', '2026-10-01'))).toEqual({ dateFrom: '2026-10-01T00:00:00.000Z', dateTo: '2026-10-04T00:00:00.000Z' });
      expect(toQueryFilters(f('custom', '2026-10-01', 'nope'))).toEqual({ dateFrom: '2026-10-01T00:00:00.000Z' });
    });
    expect(toQueryFilters(f('custom', 'nope', '2026-10-01'))).toEqual({ lastDays: 7 });
  });
  it('builds absolute bounds of the last hour for endpoints that need them from the clock it is given', () => {
    const later = new Date(NOW.getTime() + 90_000);
    expect(rangeDates(f('1h'), NOW).dateFrom).toBe('2026-10-25T11:00:00.000Z');
    expect(rangeDates(f('1h'), later).dateFrom).toBe('2026-10-25T11:01:30.000Z');
  });
  it('gives heatmap endpoints a dateFrom for relative ranges', () => {
    expect(rangeDates(f('7d'), NOW, 'UTC')).toEqual({ dateFrom: '2026-10-19T00:00:00.000Z' });
    expect(rangeDates(f('24h'), NOW)).toEqual({ dateFrom: '2026-10-24T12:00:00.000Z' });
  });
});
