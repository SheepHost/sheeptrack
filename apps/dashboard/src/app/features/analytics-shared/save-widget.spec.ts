import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { SaveWidget } from './save-widget';

it('adds the widget to the list as it is when saving, not as it was when the sheet opened', async () => {
  const w = (id: string) => ({ id, title: id, type: 'trends', params: {} });
  const api = {
    dashboards: () => of([{ id: 'd1', name: 'Main', widgets: [w('a')], updatedAt: '1' }]),
    dashboard: vi.fn(() => of({ id: 'd1', name: 'Main', widgets: [w('a'), w('added-in-another-tab')], updatedAt: '2' })),
    updateDashboard: vi.fn((_p: string, _id: string, _b: object) => of({})),
  };
  TestBed.configureTestingModule({ providers: [
    { provide: AnalyticsApi, useValue: api }, { provide: Workspace, useValue: { project: signal({ id: 'p1' }) } }, { provide: Toasts, useValue: { show: vi.fn() } },
  ] });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(SaveWidget);
  f.componentRef.setInput('type', 'funnel'); f.componentRef.setInput('params', { steps: [] }); f.componentRef.setInput('defaultTitle', 'x'.repeat(300)); f.componentRef.setInput('open', true);
  f.detectChanges(); await new Promise((r) => setTimeout(r, 0)); f.detectChanges();
  await (f.componentInstance as unknown as { save(): Promise<void> }).save();
  expect(api.updateDashboard).toHaveBeenCalledWith('p1', 'd1', { widgets: [w('a'), w('added-in-another-tab'), { title: 'x'.repeat(200), type: 'funnel', params: { steps: [] } }], updatedAt: '2' });
});
