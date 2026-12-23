import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { inTimezone } from '../testing/tz';
import { GlobalFilters, activeParams, cohortFilter, dayEnd, dayStart, defaultCustom, limitRange, localDay, shiftDays, parseFilters, serializeFilters } from './filters';

describe('global filters <-> URL', () => {
  it('parses defaults and ignores garbage', () => {
    expect(parseFilters({})).toEqual({ org: null, project: null, range: '7d', from: null, to: null, env: null, version: null, cohort: null, notCohort: null });
    expect(parseFilters({ range: 'bogus', from: '2026-01-01' }).range).toBe('7d');
    expect(parseFilters({ range: 'custom', from: '2026-01-01', to: 'nope' })).toMatchObject({ range: 'custom', from: '2026-01-01', to: null });
    expect(parseFilters({ range: '7d', from: '2026-01-01' }).from).toBeNull();
  });

  it('cohorts: ids only, removed with a null, sent as lists to the analyses', () => {
    const id = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c', f = parseFilters({ cohort: id, notCohort: 'x' });
    expect([f.cohort, f.notCohort, parseFilters({ cohort: [id, id] }).cohort]).toEqual([id, null, null]);
    expect(activeParams(f)).toEqual({ cohort: id });
    expect(serializeFilters({ cohort: null })).toEqual({ cohort: null });
    expect(cohortFilter(f)).toEqual({ cohortIds: [id] });
    expect(cohortFilter({ notCohort: id })).toEqual({ excludeCohortIds: [id] });
    expect(cohortFilter({ cohort: null, notCohort: null })).toEqual({});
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

  it('days of a given zone, also when midnight does not exist there and when the zone is unknown (UTC, like the server)', () => {
    expect(dayStart('2026-12-21', 'America/New_York')!.toISOString()).toBe('2026-12-21T05:00:00.000Z');
    expect(dayStart('2026-04-24', 'Africa/Cairo')!.toISOString()).toBe('2026-04-23T22:00:00.000Z'); // the clocks jump from 00:00 to 01:00 that day
    expect(dayStart('2026-12-21', 'Mars/Phobos')!.toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(localDay(new Date('2026-12-20T23:30:00Z'), 'Europe/Paris')).toBe('2026-12-21');
    expect(shiftDays(new Date('2026-10-26T12:00:00.123Z'), -2, 'Europe/Paris').toISOString()).toBe('2026-10-24T11:00:00.123Z');
  });

  it('a link with a period over 400 days shows its latest 400 days and says so', () => {
    const of = (from: string, to?: string) => { const f = parseFilters({ range: 'custom', from, ...(to ? { to } : {}) }); return [f.from, f.to, f.clamped]; };
    expect(of('2025-01-01', '2026-12-21')).toEqual(['2025-11-17', '2026-12-21', true]);
    expect(of('2025-11-17', '2026-12-21')).toEqual(['2025-11-17', '2026-12-21', undefined]); // exactly 400 days
    expect(of('2025-11-16', '2026-12-21')).toEqual(['2025-11-17', '2026-12-21', true]);
    const today = localDay(new Date()), open = of('2020-01-01');
    expect((Date.parse(today) - Date.parse(open[0] as string)) / 86400_000).toBe(398);
    expect(open.slice(1)).toEqual([null, true]);
  });

  it('a period made too long in the picker keeps the date just changed and moves the other one', () => {
    const was = { from: '2026-12-01' };
    expect(limitRange({ from: '2026-12-01', to: '2026-12-21' }, was)).toBeNull();
    expect(limitRange({ from: '2024-01-01', to: '2026-12-21' }, was)).toEqual({ from: '2024-01-01', to: '2025-02-03' });
    expect(limitRange({ from: '2026-12-01', to: '2028-12-21' }, was)).toEqual({ from: '2027-11-18', to: '2028-12-21' });
    expect(limitRange({ from: '2025-11-17', to: '2026-12-21' }, was)).toBeNull(); // 400 days, both included
    expect(limitRange({ from: '2024-01-01', to: null }, was)).toBeNull(); // open end: parseFilters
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

  it('changing project drops the cohort, which belongs to the other one; a project restored into a link keeps it', async () => {
    const id = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c';
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'retention', children: [] }])] });
    const router = TestBed.inject(Router), filters = TestBed.inject(GlobalFilters);
    await router.navigateByUrl(`/retention?cohort=${id}`);
    await filters.set({ org: 'o1', project: 'p1' });
    expect(filters.value()).toMatchObject({ project: 'p1', cohort: id });
    await filters.set({ project: 'p1', env: 'prod' });
    expect(filters.value().cohort).toBe(id);
    await filters.set({ project: 'p2' });
    expect(filters.value()).toMatchObject({ project: 'p2', env: 'prod', cohort: null, notCohort: null });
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
