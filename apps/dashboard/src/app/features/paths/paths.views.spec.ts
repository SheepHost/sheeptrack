import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { ActivityView } from './activity.view';
import { CorrelationView } from './correlation.view';

@Component({ imports: [ActivityView], template: `<st-activity-view kind="lifecycle" />` })
class Lifecycle {}

async function setup(result: object) {
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
    { provide: Workspace, useValue: { project: signal({ id: 'p1', timezone: 'UTC' }) } },
    { provide: GlobalFilters, useValue: { value: () => ({ range: '7d', from: null, to: null, env: null, version: null }) } },
    { provide: AnalyticsApi, useValue: { run: vi.fn(() => of(result)), eventNames: () => Promise.resolve([]) } },
  ] });
  await TestBed.inject(I18n).ready;
}

describe('views of Paths', () => {
  it('correlation shows the odds ratio of each item', async () => {
    await setup({ successUsers: 3, failureUsers: 4, items: [{ kind: 'property', key: 'plan', value: 'pro', successWith: 2, failureWith: 1, oddsRatio: 3.456, correlation: 'success' }, { kind: 'event', key: 'buy', successWith: 1, failureWith: 1, oddsRatio: null, correlation: 'failure' }] });
    const f = TestBed.createComponent(CorrelationView);
    f.detectChanges(); await f.whenStable();
    const rows = (f.componentInstance as unknown as { rows(): { prop: string; odds: string }[] }).rows();
    expect(rows.map((r) => [r.prop, r.odds])).toEqual([['plan = pro', TestBed.inject(I18n).number(3.456, 2)], ['buy', '-']]);
  });

  it('lifecycle says there is no data when nobody came, instead of an empty chart', async () => {
    const days = (n: number) => ({ buckets: ['2026-12-01', '2026-12-02'], new: [0, n], returning: [0, 0], resurrecting: [0, 0], dormant: [0, 0] });
    for (const n of [0, 1]) {
      TestBed.resetTestingModule();
      await setup(days(n));
      const f = TestBed.createComponent(Lifecycle);
      f.detectChanges(); await f.whenStable(); f.detectChanges();
      const el = f.nativeElement as HTMLElement;
      expect([!!el.querySelector('st-empty-state'), !!el.querySelector('st-series-chart')]).toEqual([n === 0, n === 1]);
    }
  });
});
