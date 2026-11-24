import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { GlobalFilters, activeParams, parseFilters, serializeFilters } from './filters';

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
});
