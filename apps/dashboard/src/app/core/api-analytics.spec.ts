import { describe, expect, it } from 'vitest';
import { rangeDates, toQueryFilters } from './api-analytics';

const NOW = new Date('2026-10-25T12:00:00Z');
const f = (range: string, from: string | null = null, to: string | null = null) => ({ range: range as never, from, to, env: null, version: null });

describe('toQueryFilters', () => {
  it('maps relative ranges to lastDays and carries env/version', () => {
    expect(toQueryFilters({ ...f('30d'), env: 'prod', version: '1.2' }, NOW)).toEqual({ lastDays: 30, environment: 'prod', appVersion: '1.2' });
    expect(toQueryFilters(f('24h'), NOW)).toEqual({ lastDays: 1 });
  });
  it('uses absolute bounds for 1h and makes custom dateTo exclusive', () => {
    expect(toQueryFilters(f('1h'), NOW).dateFrom).toBe('2026-10-25T11:00:00.000Z');
    expect(toQueryFilters(f('custom', '2026-10-01', '2026-10-03'), NOW)).toEqual({ dateFrom: '2026-10-01T00:00:00Z', dateTo: '2026-10-04T00:00:00.000Z' });
  });
  it('puts reversed custom bounds in order and never throws on an invalid date', () => {
    expect(toQueryFilters(f('custom', '2026-10-03', '2026-10-01'), NOW)).toEqual({ dateFrom: '2026-10-01T00:00:00Z', dateTo: '2026-10-04T00:00:00.000Z' });
    expect(toQueryFilters(f('custom', '2026-10-01', 'nope'), NOW)).toEqual({ dateFrom: '2026-10-01T00:00:00Z' });
    expect(toQueryFilters(f('custom', 'nope', '2026-10-01'), NOW)).toEqual({ lastDays: 7 });
  });
  it('gives heatmap endpoints a dateFrom for relative ranges', () => {
    expect(rangeDates(f('7d'), NOW)).toEqual({ dateFrom: '2026-10-18T12:00:00.000Z' });
  });
});
