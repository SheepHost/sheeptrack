import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { inTimezone } from '../testing/tz';
import { GlobalFilters, activeParams, dayEnd, dayStart, defaultCustom, localDay, parseFilters, serializeFilters } from './filters';

describe('global filters <-> URL', () => {
  it('parses defaults and ignores garbage', () => {
    expect(parseFilters({})).toEqual({ org: null, project: null, range: '7d', from: null, to: null, env: null, version: null });
    expect(parseFilters({ range: 'bogus', from: '2026-01-01' }).range).toBe('7d');
    expect(parseFilters({ range: 'custom', from: '2026-01-01', to: 'nope' })).toMatchObject({ range: 'custom', from: '2026-01-01', to: null });
    expect(parseFilters({ range: '7d', from: '2026-01-01' }).from).toBeNull();
  });

  it('puts reversed custom dates in order and drops days that do not exist', () => {
    expect(parseFilters({ range: 'custom', from: '2026-03-10', to: '2026-03-01' })).toMatchObject({ from: '2026-03-01', to: '2026-03-10' });
    expect(parseFilters({ range: 'custom', from: '2026-03-01', to: '2026-03-01' })).toMatchObject({ from: '2026-03-01', to: '2026-03-01' });
    expect(parseFilters({ range: 'custom', from: '2026-02-31', to: '2026-13-01' })).toMatchObject({ from: null, to: null });
    expect(parseFilters({ range: 'custom', from: '2028-02-29' }).from).toBe('2028-02-29');
    expect(parseFilters({ range: 'custom', from: '2026-02-29' }).from).toBeNull();
  });

  it('never shows "Custom" over the data of another period', () => {
    // no usable bound at all: the default range, which is also what the data shows
    expect(parseFilters({ range: 'custom' })).toMatchObject({ range: '7d', from: null, to: null });
    expect(parseFilters({ range: 'custom', from: 'nope', to: '2026-02-31' })).toMatchObject({ range: '7d', from: null, to: null });
    // only an end: the 7 days that end there (month and year boundaries included)
    expect(parseFilters({ range: 'custom', to: '2026-10-10' })).toMatchObject({ range: 'custom', from: '2026-10-04', to: '2026-10-10' });
    expect(parseFilters({ range: 'custom', to: '2026-01-03' })).toMatchObject({ from: '2025-12-28', to: '2026-01-03' });
    expect(parseFilters({ range: 'custom', to: '2028-03-02' })).toMatchObject({ from: '2028-02-25' });
    // only a start stays open-ended (up to now)
    expect(parseFilters({ range: 'custom', from: '2026-10-10' })).toMatchObject({ range: 'custom', from: '2026-10-10', to: null });
  });

  it('local day helpers: real days only, the end is the next local midnight', () => {
    expect(dayStart('2026-02-31')).toBeNull();
    expect(dayStart('2026-13-01')).toBeNull();
    expect(dayStart('2026-1-1')).toBeNull();
    expect(dayStart(null)).toBeNull();
    expect(dayEnd('2026-02-31')).toBeNull();
    expect(dayStart('2028-02-29')).toEqual(new Date(2028, 1, 29));
    expect(dayEnd('2026-12-31')).toEqual(new Date(2027, 0, 1));
    inTimezone('Europe/Paris', () => {
      expect(dayEnd('2026-10-25')!.getTime() - dayStart('2026-10-25')!.getTime()).toBe(25 * 3600_000);
      expect(localDay(new Date(2026, 2, 29, 23, 59))).toBe('2026-03-29');
      expect(defaultCustom(new Date(2026, 2, 31, 0, 30))).toEqual({ from: '2026-03-25', to: '2026-03-31' });
    });
  });

  it('omits defaults and clears custom dates when leaving custom', () => {
    expect(serializeFilters({ range: '7d', env: 'prod' })).toEqual({ range: null, from: null, to: null, env: 'prod' });
    expect(activeParams(parseFilters({ project: 'p1', range: '30d', version: '1.2.0' }))).toEqual({ project: 'p1', range: '30d', version: '1.2.0' });
  });

  it('round-trips through the router and keeps unrelated params', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'sessions', children: [] }])] });
    const router = TestBed.inject(Router);
    const filters = TestBed.inject(GlobalFilters);
    await router.navigateByUrl('/sessions?q=abc&project=p1');
    expect(filters.value().project).toBe('p1');
    await filters.set({ env: 'prod', range: '90d' });
    expect(router.url).toContain('q=abc');
    expect(router.url).toContain('env=prod');
    expect(router.url).toContain('range=90d');
    expect(filters.value()).toMatchObject({ project: 'p1', env: 'prod', range: '90d' });
    await filters.set({ env: null, range: '7d' });
    expect(router.url).toBe('/sessions?q=abc&project=p1');
  });

  it('keeps the same value object when only an unrelated param changes, so nothing refetches', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'sessions', children: [] }])] });
    const router = TestBed.inject(Router);
    const filters = TestBed.inject(GlobalFilters);
    await router.navigateByUrl('/sessions?project=p1&sort=asc');
    const before = filters.value();
    await router.navigateByUrl('/sessions?project=p1&sort=desc&q=x');
    expect(filters.value()).toBe(before);
    await router.navigateByUrl('/sessions?project=p1&range=30d&sort=desc');
    expect(filters.value()).not.toBe(before);
    expect(filters.value().range).toBe('30d');
  });
});
