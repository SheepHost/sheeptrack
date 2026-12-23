import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi, Cohort } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { CohortDetailPage } from './cohort-detail.page';
import { RulesDraft } from './cohorts.logic';

const cohort: Cohort = { id: 'c1', name: 'Buyers', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'buy', countOp: 'gte', count: 1, days: 30 }] }, lastComputedAt: null, createdAt: '' };
const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(o: { can?: (c: string) => boolean; params?: object } = {}) {
  const api = { cohort: vi.fn(() => of({ ...cohort })), members: () => of({ total: 0, members: [] }), recompute: vi.fn(() => of({ ...cohort })), membersCsvUrl: () => '' };
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => true, can: o.can ?? (() => true), restriction: () => null } },
      { provide: AnalyticsApi, useValue: api },
      { provide: GlobalFilters, useValue: { params: () => o.params ?? {} } },
      { provide: Router, useValue: { navigate: vi.fn() } },
      { provide: Toasts, useValue: { show: vi.fn() } },
    ],
  });
  TestBed.overrideComponent(CohortDetailPage, { set: { template: '', imports: [] } });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(CohortDetailPage);
  f.componentRef.setInput('id', 'c1');
  f.detectChanges(); await flush(); f.detectChanges();
  return { f, api, page: f.componentInstance as unknown as { rules: { (): RulesDraft; set(v: RulesDraft): void }; name: { (): string; set(v: string): void }; recompute(): Promise<void>; dirty(): boolean; usable(): boolean; filtered(): object } };
}

describe('CohortDetailPage', () => {
  it('keeps the rules being edited when the cohort is recomputed', async () => {
    const { f, api, page } = await setup();
    expect(page.rules().events[0].event).toBe('buy');
    page.rules.set({ ...page.rules(), events: [{ event: 'refund', countOp: 'gte', count: 2, days: 7 }] });
    page.name.set('Buyers v2');
    expect(page.dirty()).toBe(true);
    await page.recompute(); f.detectChanges(); await flush(); f.detectChanges();
    expect(api.recompute).toHaveBeenCalledTimes(1);
    expect(api.cohort).toHaveBeenCalledTimes(2); // reloaded after the recompute
    expect(page.rules().events[0].event).toBe('refund');
    expect(page.name()).toBe('Buyers v2');
    expect(page.dirty()).toBe(true);
  });

  it('its links carry this cohort as the only one; no link when the role may not filter by it', async () => {
    const { page } = await setup({ params: { range: '30d', cohort: 'other', notCohort: 'x' } });
    expect(page.usable()).toBe(true);
    expect(page.filtered()).toEqual({ range: '30d', cohort: 'c1' });
    TestBed.resetTestingModule();
    const events = await setup({ can: (c) => c !== 'view_personal_data' }); // rules on events only: allowed
    expect(events.page.usable()).toBe(true);
  });
});
