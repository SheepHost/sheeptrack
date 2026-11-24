import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi, Dashboard, Widget } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { DashboardPage } from './dashboard.page';

const w = (id: string): Widget => ({ id, title: id, type: 'trends', params: {} });
const dash = (ids: string[], name = 'Main', updatedAt = '1'): Dashboard => ({ id: 'd1', name, widgets: ids.map(w), updatedAt });
const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(updateDashboard: (b: { name?: string; widgets?: Widget[] }) => unknown, server = dash(['a', 'b', 'c'])) {
  const toasts = { show: vi.fn() };
  const api = {
    dashboard: vi.fn(() => of(server)),
    dashboardResults: () => of([]),
    annotations: () => of([]),
    updateDashboard: vi.fn((_p: string, _id: string, b: { name?: string; widgets?: Widget[] }) => updateDashboard(b)),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => true } },
      { provide: AnalyticsApi, useValue: api },
      { provide: GlobalFilters, useValue: { params: () => ({}) } },
      { provide: Router, useValue: { navigate: vi.fn() } },
      { provide: Toasts, useValue: toasts },
    ],
  });
  TestBed.overrideComponent(DashboardPage, { set: { template: '', imports: [] } });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(DashboardPage);
  f.componentRef.setInput('id', 'd1');
  f.detectChanges();
  await flush(); f.detectChanges();
  const page = f.componentInstance as unknown as { widgets(): Widget[]; remove(i: number): void; move(i: number, by: number): void; rename(): void; name: { set(v: string): void } };
  return { page, api, toasts, f };
}
const ids = (a: Widget[] | undefined) => (a ?? []).map((x) => x.id);

describe('DashboardPage saves', () => {
  it('does not lose a second deletion made while the first save is in flight', async () => {
    const gates: Subject<Dashboard>[] = [];
    let server = dash(['a', 'b', 'c']);
    const { page, api } = await setup((b) => { const g = new Subject<Dashboard>(); gates.push(g); server = { ...server, widgets: b.widgets! }; return g; });
    page.remove(0); // a
    page.remove(1); // the list on screen is still a b c: the click aims at b, not at whatever sits at index 1 later
    await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1); // second one waits for the first
    gates[0].next(server); gates[0].complete(); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(2);
    expect(ids(api.updateDashboard.mock.calls[1][2].widgets)).toEqual(['c']); // started from the list the first save returned
    gates[1].next(server); gates[1].complete(); await flush();
    expect(ids(page.widgets())).toEqual(['c']);
  });

  it('skips an edit whose widget is already gone', async () => {
    let server = dash(['a', 'b']);
    const { page, api } = await setup((b) => { server = { ...server, widgets: b.widgets! }; return of(server); }, server);
    page.remove(0); page.remove(0); // same widget clicked twice
    await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    expect(ids(page.widgets())).toEqual(['b']);
  });

  it('a rename answer never brings back a widget removed by a save that finished first', async () => {
    const renameGate = new Subject<Dashboard>();
    const { page, api } = await setup((b) => (b.name ? renameGate : of(dash(['b', 'c'], 'Main', '2'))));
    page.name.set('Renamed'); page.rename();
    page.remove(0); await flush();
    expect(ids(page.widgets())).toEqual(['b', 'c']);
    // the rename answer carries the list it saw before the removal
    renameGate.next(dash(['a', 'b', 'c'], 'Renamed', '1')); renameGate.complete(); await flush();
    expect(ids(page.widgets())).toEqual(['b', 'c']);
    expect(api.updateDashboard).toHaveBeenCalledTimes(2);
  });

  it('after a failed save, the next queued edit starts from what the server holds', async () => {
    let n = 0;
    const server = dash(['a', 'b', 'c']);
    const { page, api, toasts } = await setup((b) => (++n === 1 ? throwError(() => new Error('boom')) : of({ ...server, widgets: b.widgets! })), server);
    page.remove(0); page.remove(1); await flush();
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(api.dashboard).toHaveBeenCalledTimes(2); // initial load + refetch after the failure
    expect(ids(api.updateDashboard.mock.calls[1][2].widgets)).toEqual(['a', 'c']);
  });
});
