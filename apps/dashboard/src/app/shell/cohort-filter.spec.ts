import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi, Cohort } from '../core/api-analytics';
import { Filters, GlobalFilters, parseFilters } from '../core/filters';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';
import { Workspace } from '../core/workspace';
import { CohortChoices, CohortFilter, CohortNote, cohortNamesPeople } from './cohort-filter';

const A = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b01', B = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b02', GONE = '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b09';
const cohort = (id: string, name: string, kind: Cohort['kind'] = 'dynamic', rules: object[] = [{ type: 'event', event: 'buy' }]): Cohort =>
  ({ id, name, kind, definition: kind === 'static' ? null : { match: 'all', rules: rules as never }, lastComputedAt: null, createdAt: '' });

async function setup(o: { cohorts?: Cohort[]; fail?: boolean; filters?: Partial<Filters>; can?: boolean; view?: 'on' | 'ignored' | 'off'; open?: boolean } = {}) {
  const value = signal<Filters>({ ...parseFilters({ project: 'p' }), ...o.filters }), state = { fail: !!o.fail };
  const set = vi.fn((p: Partial<Filters>) => { value.update((v) => ({ ...v, ...p })); return Promise.resolve(true); });
  const api = { cohorts: vi.fn(() => (state.fail ? throwError(() => new Error('down')) : of(o.cohorts ?? [cohort(B, 'Testers', 'static'), cohort(A, 'Buyers')]))) };
  TestBed.configureTestingModule({ providers: [provideRouter([]),
    { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => true } },
    { provide: GlobalFilters, useValue: { value, set, params: () => ({}) } }, { provide: AnalyticsApi, useValue: api },
    { provide: Workspace, useValue: { project: signal({ id: 'p' }), can: (c: string) => c !== 'view_personal_data' || o.can !== false } },
  ] });
  await TestBed.inject(I18n).ready;
  const panel = TestBed.createComponent(CohortFilter), note = TestBed.createComponent(CohortNote);
  for (const f of [panel, note]) f.componentRef.setInput('view', o.view ?? 'on');
  const settle = async () => { for (let i = 0; i < 4; i++) { panel.detectChanges(); note.detectChanges(); await new Promise((r) => setTimeout(r)); } };
  await settle();
  if (o.open !== false) { TestBed.inject(CohortChoices).open(); await settle(); }
  const el = panel.nativeElement as HTMLElement;
  return { el, note: note.nativeElement as HTMLElement, api, set, settle, state, value, selects: () => [...el.querySelectorAll('select')], names: (i: number) => [...el.querySelectorAll('select')[i].options].map((x) => x.text.trim()) };
}
const pick = (s: HTMLSelectElement, v: string) => { s.value = v; s.dispatchEvent(new Event('change')); };

describe('cohort filter of the shared panel', () => {
  it('asks for the cohorts only when the panel opens, then lists them by name', async () => {
    const x = await setup({ open: false });
    expect(x.api.cohorts).not.toHaveBeenCalled();
    TestBed.inject(CohortChoices).open(); await x.settle();
    expect(x.names(0)).toEqual(['Everyone', 'Buyers', 'Testers']); expect(x.names(1)).toEqual(['None left out', 'Buyers', 'Testers']);
    expect(x.note.textContent!.trim()).toBe('');
  });
  it('sets one or both cohorts; the same one in and out is never kept', async () => {
    const x = await setup();
    pick(x.selects()[0], A); await x.settle();
    expect(x.note.textContent).toContain('Only the cohort "Buyers"');
    pick(x.selects()[1], B); await x.settle();
    expect([x.value().cohort, x.value().notCohort]).toEqual([A, B]);
    expect(x.note.textContent).toContain('Only the cohort "Buyers", without the cohort "Testers"');
    pick(x.selects()[1], A); await x.settle();
    expect([x.value().cohort, x.value().notCohort]).toEqual([null, A]);
    expect(x.note.textContent).toContain('Everyone except the cohort "Buyers"');
    x.note.querySelector('button')!.click(); await x.settle();
    expect([x.value().cohort, x.value().notCohort]).toEqual([null, null]);
    expect(x.note.querySelector('.note')).toBeNull();
  });
  it('names the cohort of a link without opening the panel, and says when it no longer exists', async () => {
    const x = await setup({ open: false, filters: { cohort: A } });
    expect(x.api.cohorts).toHaveBeenCalledTimes(1);
    expect(x.note.textContent).toContain('Buyers');
    TestBed.resetTestingModule();
    const y = await setup({ filters: { cohort: GONE } });
    expect(y.note.textContent).toContain('no longer exists');
    expect(y.names(0)).toContain('Cohort not found'); expect(y.selects()[0].value).toBe(GONE);
  });
  it('no cohort yet: says what one is and where to create it', async () => {
    const x = await setup({ cohorts: [] });
    expect(x.selects().length).toBe(0);
    expect(x.el.querySelector('a')!.getAttribute('href')).toBe('/cohorts');
  });
  it('a failed load can be retried', async () => {
    const x = await setup({ fail: true });
    expect(x.el.textContent).toContain('could not be loaded');
    x.state.fail = false; x.el.querySelector('button')!.click(); await x.settle();
    expect(x.names(0)).toContain('Buyers');
  });
  it('a view whose figures are not kept per person says so', async () => {
    const x = await setup({ view: 'ignored', filters: { cohort: A } });
    expect(x.selects().length).toBe(0); expect(x.note.textContent).toContain('shows everyone');
    TestBed.resetTestingModule();
    expect((await setup({ view: 'off', filters: { cohort: A } })).note.querySelector('.note')).toBeNull();
  });
  it('without view_personal_data only cohorts built on events are offered', async () => {
    expect(cohortNamesPeople(cohort(A, 'x', 'dynamic', [{ type: 'event', event: 'a', properties: [] }]))).toBe(false);
    expect(cohortNamesPeople(cohort(A, 'x', 'dynamic', [{ type: 'event', event: 'a', properties: [{ key: 'k', op: 'set' }] }]))).toBe(true);
    expect(cohortNamesPeople(cohort(A, 'x', 'dynamic', [{ type: 'person', key: 'plan' }]))).toBe(true);
    const x = await setup({ can: false });
    expect(x.names(0)).toEqual(['Everyone', 'Buyers']);
    TestBed.resetTestingModule();
    expect((await setup({ can: false, cohorts: [cohort(B, 'Testers', 'static')] })).el.textContent).toContain('Your role cannot filter by them');
  });
});
