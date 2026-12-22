import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi, Dashboard, Widget } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { setTimezone } from '../../testing/tz';
import { Toasts } from '../../ui';
import { DashboardPage } from './dashboard.page';

const TOOLBAR = { range: '7d', from: null, to: null, env: null, version: null };
const w = (id: string): Widget => ({ id, title: id, type: 'trends', params: {} });
const dash = (ids: string[], name = 'Main', updatedAt = '1'): Dashboard => ({ id: 'd1', name, widgets: ids.map(w), updatedAt });
const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(updateDashboard: (b: { name?: string; widgets?: Widget[] }) => unknown, server = dash(['a', 'b', 'c']), fetchDashboard?: () => unknown) {
  const toasts = { show: vi.fn() };
  const state = { server };
  const project = signal<{ id: string }>({ id: 'p1' });
  const api = {
    dashboard: vi.fn(() => (fetchDashboard ? fetchDashboard() : of(state.server))),
    run: vi.fn((_p: string, _t: string, _b: object) => of({ interval: 'day', buckets: [], series: [] })),
    annotations: () => of([]),
    updateDashboard: vi.fn((_p: string, _id: string, b: { name?: string; widgets?: Widget[] }) => updateDashboard(b)),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { project, canWrite: () => true, can: () => true } },
      { provide: AnalyticsApi, useValue: api },
      { provide: GlobalFilters, useValue: { params: () => ({}), value: () => TOOLBAR } },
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
  const page = f.componentInstance as unknown as {
    widgets(): Widget[]; remove(i: number): void; move(i: number, by: number): void; toggleWide(i: number): void; rename(): void;
    name: { (): string; set(v: string): void }; typeName(v: string): void;
  };
  return { page, api, toasts, f, state, project, i18n: TestBed.inject(I18n) };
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

  it('a rename and the saves around it run in order: no answer brings back an older name or list', async () => {
    const gates: Subject<Dashboard>[] = [];
    const server = { current: dash(['a', 'b', 'c'], 'Main', '1') };
    const { page, api } = await setup((b) => {
      const g = new Subject<Dashboard>(); gates.push(g);
      server.current = { ...server.current, ...(b.name ? { name: b.name } : {}), ...(b.widgets ? { widgets: b.widgets } : {}), updatedAt: String(gates.length + 1) };
      return g;
    });
    page.remove(0); // save 1 (in flight)
    page.typeName('Renamed'); page.rename(); // rename waits behind it
    page.remove(1); // save 2 aims at b, waits behind the rename
    await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    // The first save answers with the OLD name: it must not win over the rename that comes next.
    gates[0].next(server.current); gates[0].complete(); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(2);
    expect(api.updateDashboard.mock.calls[1][2]).toEqual({ name: 'Renamed' });
    gates[1].next(server.current); gates[1].complete(); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(3);
    expect(ids(api.updateDashboard.mock.calls[2][2].widgets)).toEqual(['c']); // from the list the rename answered with
    expect(api.updateDashboard.mock.calls[2][2].name).toBeUndefined();
    gates[2].next(server.current); gates[2].complete(); await flush();
    expect(ids(page.widgets())).toEqual(['c']);
    expect(page.name()).toBe('Renamed');
  });

  it('after a failed save, the next queued edit starts from what the server holds (which is not what the screen shows)', async () => {
    let n = 0;
    const { page, api, toasts, state } = await setup((b) => {
      if (++n === 1) { state.server = dash(['a', 'b', 'c', 'd'], 'Main', '2'); return throwError(() => new Error('boom')); } // someone added `d` meanwhile
      return of({ ...state.server, widgets: b.widgets! });
    });
    page.remove(0); page.remove(1); await flush(); // a (fails), then b
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(api.dashboard).toHaveBeenCalledTimes(2); // initial load + refetch after the failure
    // Started from the server's list a b c d (not from the screen's a b c): without the refetch this would be [a, c].
    expect(ids(api.updateDashboard.mock.calls[1][2].widgets)).toEqual(['a', 'c', 'd']);
  });

  it('falls back to a full reload when even the refetch after a failed save fails', async () => {
    let n = 0, fetches = 0;
    const server = dash(['a', 'b', 'c', 'd'], 'Main', '2');
    const { page, api, f } = await setup(
      (b) => (++n === 1 ? throwError(() => new Error('boom')) : of({ ...server, widgets: b.widgets! })),
      dash(['a', 'b', 'c']),
      () => (++fetches === 1 ? of(dash(['a', 'b', 'c'])) : fetches === 2 ? throwError(() => new Error('offline')) : of(server)),
    );
    page.remove(0); page.remove(1); await flush(); f.detectChanges();
    expect(api.dashboard).toHaveBeenCalledTimes(3); // load, refetch (fails), reload()
    // reload() answered (synchronously here) before the next queued edit started: it was computed from the server's list a b c d.
    expect(ids(api.updateDashboard.mock.calls[1][2].widgets)).toEqual(['a', 'c', 'd']);
  });

  it('keeps going after an edit that throws: the queue is not left rejected', async () => {
    const bad = { id: 'a', title: 'a', type: 'trends', params: {}, get layout(): never { throw new Error('boom'); } } as unknown as Widget;
    const server = { ...dash(['a', 'b', 'c']), widgets: [bad, w('b'), w('c')] };
    const { page, api, toasts } = await setup((b) => of({ ...server, widgets: b.widgets! }), server);
    page.toggleWide(0); // its edit throws before any request
    page.remove(1); await flush(); // b
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(ids(api.updateDashboard.mock.calls[0][2].widgets)).toEqual(['a', 'c']);
  });

  it('a job that rejects (here: the toast itself throws) does not leave the queue rejected: later edits still run', async () => {
    let n = 0;
    const { page, api, toasts } = await setup((b) => (++n === 1 ? throwError(() => new Error('boom')) : of(dash(b.widgets!.map((x) => x.id!), 'Main', '2'))));
    toasts.show.mockImplementationOnce(() => { throw new Error('toast broke'); });
    page.remove(0); page.remove(1); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(2);
    expect(ids(api.updateDashboard.mock.calls[1][2].widgets)).toEqual(['a', 'c']);
  });

  it('refuses to move past the ends: no request is sent', async () => {
    const { page, api } = await setup(() => of(dash(['a', 'b', 'c'])));
    page.move(0, -1); page.move(2, 1); await flush();
    expect(api.updateDashboard).not.toHaveBeenCalled();
    page.move(0, 1); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    expect(ids(api.updateDashboard.mock.calls[0][2].widgets)).toEqual(['b', 'a', 'c']);
  });

  it('never aims at a widget without id by its position: the edit is refused and logged', async () => {
    const server = { ...dash(['a', 'b']), widgets: [{ title: 'x', type: 'trends', params: {} } as Widget, w('b')] };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { page, api } = await setup(() => of(server), server);
      page.remove(0); await flush();
      expect(api.updateDashboard).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      page.remove(1); await flush(); // the widget with an id is still editable
      expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it('drops a queued edit, with a toast, when another project is on screen by the time it runs', async () => {
    const gate = new Subject<Dashboard>();
    const { page, api, toasts, project, i18n } = await setup(() => gate);
    page.remove(0); page.remove(1); // second one (b) waits behind the first
    await flush(); // the first save is in flight
    project.set({ id: 'p2' });
    gate.next(dash(['b', 'c'])); gate.complete(); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('dashboards.editAbandoned'), 'error');
    expect(i18n.t('dashboards.editAbandoned')).not.toBe('dashboards.editAbandoned');
  });

  it('drops a queued edit, with a toast, when another dashboard is on screen', async () => {
    const gate = new Subject<Dashboard>();
    const { page, api, toasts, f } = await setup(() => gate);
    page.remove(0); page.remove(1);
    await flush();
    f.componentRef.setInput('id', 'd2');
    gate.next(dash(['b', 'c'])); gate.complete(); await flush();
    expect(api.updateDashboard).toHaveBeenCalledTimes(1);
    expect(toasts.show).toHaveBeenCalledTimes(1);
  });
});

describe('DashboardPage and other editors', () => {
  it('sends the version each list was made from, so the server can refuse a stale one', async () => {
    let n = 1;
    const { page, api, toasts, i18n, state } = await setup((b) => {
      if (n === 2) { n++; state.server = dash(['b', 'c', 'd'], 'Main', '9'); return throwError(() => new HttpErrorResponse({ status: 409, error: { error: 'dashboard_changed' } })); }
      return of({ ...dash([], 'Main', `v${++n}`), widgets: b.widgets! });
    });
    page.remove(0); page.remove(1); await flush(); // the second one is refused
    page.move(0, 1); await flush();
    expect(api.updateDashboard.mock.calls.map((c) => (c[2] as { updatedAt?: string }).updatedAt)).toEqual(['1', 'v2', '9']);
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('dashboards.conflict'), 'error');
    expect(ids(api.updateDashboard.mock.calls[2][2].widgets)).toEqual(['c', 'b', 'd']); // the widget added elsewhere is still there
  });

  it('goes back to the list when another project is chosen, not on the first load', async () => {
    const { project, f } = await setup(() => of(dash([])));
    const nav = TestBed.inject(Router).navigate as unknown as ReturnType<typeof vi.fn>;
    expect(nav).not.toHaveBeenCalled();
    project.set({ id: 'p1' }); f.detectChanges(); // the same project, refreshed
    expect(nav).not.toHaveBeenCalled();
    project.set({ id: 'p2' }); f.detectChanges();
    expect(nav).toHaveBeenCalledWith(['/dashboards'], { queryParams: {} });
  });
});

describe('DashboardPage title', () => {
  it('a save answer does not overwrite a title being typed', async () => {
    const { page, f } = await setup((b) => of(dash(b.widgets!.map((x) => x.id!), 'Main', '2')));
    page.typeName('My new ti'); // typing, not blurred yet
    page.remove(0); await flush(); f.detectChanges();
    expect(page.name()).toBe('My new ti');
  });

  it('follows the server when the user has not touched the field', async () => {
    const { page, f } = await setup((b) => of(dash(b.widgets!.map((x) => x.id!), 'Renamed elsewhere', '2')));
    page.remove(0); await flush(); f.detectChanges();
    expect(page.name()).toBe('Renamed elsewhere');
  });

  it('puts the server title back in the field when the rename fails', async () => {
    const { page, f, toasts } = await setup(() => throwError(() => new Error('400')));
    page.typeName('Nope'); page.rename(); await flush(); f.detectChanges();
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(page.name()).toBe('Main');
  });

  it('keeps the title typed after the rename was sent when the user goes on typing', async () => {
    const gate = new Subject<Dashboard>();
    const { page, f } = await setup(() => gate);
    page.typeName('One'); page.rename(); await flush();
    page.typeName('One more'); // before the answer
    gate.next(dash(['a', 'b', 'c'], 'One', '2')); gate.complete(); await flush(); f.detectChanges();
    expect(page.name()).toBe('One more');
  });
});

describe('DashboardPage read-only (real template)', () => {
  async function mount(canWrite: boolean) {
    const real = (id: string): Widget => ({ id, title: id, type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'x', math: 'total' }], filters: {} } as never });
    const api = { dashboard: () => of({ ...dash([]), widgets: [real('a'), real('b')] }), run: () => of({ interval: 'day', buckets: [], series: [] }), annotations: () => of([]), updateDashboard: vi.fn<(...a: never[]) => unknown>() };
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => canWrite, can: () => canWrite } },
        { provide: AnalyticsApi, useValue: api },
        { provide: GlobalFilters, useValue: { params: () => ({}), value: () => TOOLBAR } },
        { provide: Toasts, useValue: { show: vi.fn() } },
        provideRouter([]),
      ],
    });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(DashboardPage);
    f.componentRef.setInput('id', 'd1');
    f.detectChanges();
    await vi.waitFor(() => { f.detectChanges(); expect((f.nativeElement as HTMLElement).querySelectorAll('section.widget')).toHaveLength(2); });
    return { f, api, el: f.nativeElement as HTMLElement, i18n: TestBed.inject(I18n) };
  }

  it('the bin asks before it removes a widget', async () => {
    const { f, api, el, i18n } = await mount(true);
    api.updateDashboard.mockImplementation((_p: string, _id: string, b: { widgets: Widget[] }) => of({ ...dash([]), widgets: b.widgets }));
    const label = i18n.t('ana.delete');
    el.querySelectorAll('section.widget')[1].querySelector<HTMLElement>(`button[aria-label="${label}"]`)!.click();
    f.detectChanges(); await flush();
    expect(api.updateDashboard).not.toHaveBeenCalled();
    const sheet = [...document.querySelectorAll('dialog')].find((d) => d.textContent!.includes(i18n.t('dashboards.removeMsg', { name: 'b' })))!;
    [...sheet.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!.click();
    await flush();
    expect(api.updateDashboard.mock.calls.map((c) => ids((c as unknown as [string, string, { widgets: Widget[] }])[2].widgets))).toEqual([['a']]);
  });

  it('a viewer reads the notes without the form and the bins that would be refused', async () => {
    for (const can of [false, true]) {
      TestBed.resetTestingModule();
      const { f, el, i18n } = await mount(can);
      const p = f.componentInstance as unknown as { notes: { set(v: object[]): void }; notesOpen: { set(v: boolean): void } };
      p.notes.set([{ id: 'n1', ts: '2026-11-01T00:00:00Z', text: 'Launch' }]); p.notesOpen.set(true); f.detectChanges();
      const card = el.querySelector('section.notes')!;
      expect(card.textContent).toContain('Launch');
      expect([!!card.querySelector('form'), !!card.querySelector(`button[aria-label="${i18n.t('ana.delete')}"]`)]).toEqual([can, can]);
    }
  });

  it('a viewer sees the widgets but none of the edit controls, and the title is read-only', async () => {
    const { el, i18n } = await mount(false);
    const labels = [...el.querySelectorAll('button, a')].filter((x) => !x.closest('dialog')).map((x) => x.getAttribute('aria-label') ?? x.textContent?.trim());
    for (const k of ['ana.moveUp', 'ana.moveDown', 'dashboards.wide', 'ana.edit', 'ana.delete', 'dashboards.addHere']) expect(labels, k).not.toContain(i18n.t(k));
    expect(el.querySelector<HTMLInputElement>('input.title')!.readOnly).toBe(true);
    expect(labels).toContain(i18n.t('dashboards.annotations') + ' (0)'); // reading annotations stays available
  });

  it('a member gets the controls', async () => {
    const { el, i18n } = await mount(true);
    const labels = [...el.querySelectorAll('button, a')].filter((x) => !x.closest('dialog')).map((x) => x.getAttribute('aria-label') ?? x.textContent?.trim());
    for (const k of ['ana.moveUp', 'ana.moveDown', 'dashboards.wide', 'ana.edit', 'ana.delete', 'dashboards.addHere']) expect(labels, k).toContain(i18n.t(k));
    expect(el.querySelector<HTMLInputElement>('input.title')!.readOnly).toBe(false);
  });
});

describe('DashboardPage notes', () => {
  type Notes = { notes(): { id: string; ts: string; text: string }[]; noteText: { set(v: string): void }; noteDate: { (): string; set(v: string): void }; addNote(): Promise<void> };
  const note = (id: string) => ({ id, ts: '2026-11-01T00:00:00Z', text: id });

  it('shows the notes of the project on screen: a late answer for the previous project is dropped', async () => {
    const { page, api, project } = await setup(() => of(dash([])));
    const late = new Subject<ReturnType<typeof note>[]>();
    (api as unknown as { annotations: (p: string) => unknown }).annotations = (p: string) => (p === 'p2' ? late : of([note('of-p3')]));
    project.set({ id: 'p2' }); await flush();          // asks for p2's notes, slow
    project.set({ id: 'p3' }); await flush();          // p3's come at once
    expect((page as unknown as Notes).notes().map((n) => n.id)).toEqual(['of-p3']);
    late.next([note('of-p2')]); late.complete(); await flush();
    expect((page as unknown as Notes).notes().map((n) => n.id)).toEqual(['of-p3']);
  });

  it('adds nothing for an empty text or date, and one note for a double click', async () => {
    const { page, api } = await setup(() => of(dash([])));
    const gate = new Subject<unknown>();
    const add = vi.fn(() => gate);
    (api as unknown as { addAnnotation: unknown }).addAnnotation = add;
    const n = page as unknown as Notes;
    await n.addNote(); n.noteText.set('   '); await n.addNote();
    expect(add).not.toHaveBeenCalled();
    n.noteText.set('Launch'); n.noteDate.set(''); await n.addNote();
    expect(add).not.toHaveBeenCalled();
    n.noteDate.set('2026-11-01');
    void n.addNote(); void n.addNote(); await flush();
    expect(add).toHaveBeenCalledTimes(1);
    gate.next({}); gate.complete(); await flush();
    void n.addNote(); await flush(); // free again once the first one is done (the text was cleared: nothing to send)
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('defaults the note date to the local day, not the UTC one', async () => {
    const restore = setTimezone('Pacific/Auckland');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T23:30:00Z')); // already 2 December (12:30) in Auckland
      const { page } = await setup(() => of(dash([])));
      expect((page as unknown as Notes).noteDate()).toBe('2026-12-02');
    } finally { vi.useRealTimers(); restore(); }
  });
});
