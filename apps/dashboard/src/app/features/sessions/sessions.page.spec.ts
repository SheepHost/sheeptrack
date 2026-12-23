import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObserveApi } from '../../core/api-observe';
import { FlagsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { ReplayQueue } from './replay-queue';
import { SessionsPage } from './sessions.page';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('SessionsPage cursor', () => {
  it('never sends the old cursor with new filters, and returns to page one', async () => {
    const calls: { env?: string; cursor?: string | null }[] = [];
    const sessions = vi.fn(async (_p: string, q: { environment?: string; cursor?: string | null }) => { calls.push({ env: q.environment, cursor: q.cursor }); return { items: [], nextCursor: 'c2' }; });
    const global = signal({ project: 'p1', env: 'prod' } as Record<string, unknown>);
    TestBed.configureTestingModule({
      providers: [
        { provide: ObserveApi, useValue: { sessions } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/sessions', currentNavigation: () => null, lastSuccessfulNavigation: () => null } },
        { provide: ActivatedRoute, useValue: { queryParams: new BehaviorSubject({}) } },
        { provide: GlobalFilters, useValue: { value: global, params: () => ({}) } },
        { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => true, can: () => true, restriction: () => null } },
        { provide: Toasts, useValue: { show: vi.fn() } },
        { provide: ReplayQueue, useValue: {} },
        { provide: FlagsApi, useValue: { list: () => new BehaviorSubject([]) } },
      ],
    });
    TestBed.overrideComponent(SessionsPage, { set: { template: '', imports: [] } });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(SessionsPage);
    f.detectChanges(); await flush(); f.detectChanges();
    const page = f.componentInstance as unknown as { next(): void; prev(): void; index(): number };
    expect(calls).toEqual([{ env: 'prod', cursor: undefined }]);

    page.next(); f.detectChanges(); await flush();
    expect(calls.at(-1)).toEqual({ env: 'prod', cursor: 'c2' });
    expect(page.index()).toBe(1);

    // Filters change: the very next request is page one with the new filters, never the old cursor.
    global.set({ project: 'p1', env: 'staging' });
    f.detectChanges(); await flush(); f.detectChanges();
    expect(calls.filter((c) => c.env === 'staging').map((c) => c.cursor)).toEqual([undefined]);
    expect(page.index()).toBe(0);

    // Back to the earlier filters: still page one, the stack of the old ones is gone.
    page.next(); f.detectChanges(); await flush();
    global.set({ project: 'p1', env: 'prod' });
    f.detectChanges(); await flush(); f.detectChanges();
    expect(calls.at(-1)).toEqual({ env: 'prod', cursor: undefined });
    expect(page.index()).toBe(0);
  });

  it('comes back from a session to the page it was opened from, and to page one from anywhere else', async () => {
    const calls: (string | null | undefined)[] = [];
    const sessions = vi.fn(async (_p: string, q: { cursor?: string | null }) => { calls.push(q.cursor); return { items: [{ id: 's1' }], nextCursor: `after-${q.cursor ?? 'start'}` }; });
    let from = '/overview';
    const nav = () => ({ previousNavigation: { finalUrl: from } });
    const global = signal({ project: 'p1' } as Record<string, unknown>);
    TestBed.configureTestingModule({
      providers: [
        { provide: ObserveApi, useValue: { sessions } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/sessions', currentNavigation: nav, lastSuccessfulNavigation: nav } },
        { provide: ActivatedRoute, useValue: { queryParams: new BehaviorSubject({}) } },
        { provide: GlobalFilters, useValue: { value: global, params: () => ({}) } },
        { provide: Workspace, useValue: { project: signal({ id: 'p1' }), canWrite: () => true, can: () => true, restriction: () => null } },
        { provide: Toasts, useValue: { show: vi.fn() } },
        { provide: ReplayQueue, useValue: { set: vi.fn() } },
        { provide: FlagsApi, useValue: { list: () => new BehaviorSubject([]) } },
      ],
    });
    TestBed.overrideComponent(SessionsPage, { set: { template: '', imports: [] } });
    await TestBed.inject(I18n).ready;
    const show = async () => {
      const f = TestBed.createComponent(SessionsPage);
      const settle = async () => { f.detectChanges(); await flush(); f.detectChanges(); };
      await settle();
      return { f, settle, page: f.componentInstance as unknown as { next(): void; prev(): void; index(): number; open(r: { id: string }): void } };
    };
    const a = await show();
    a.page.next(); await a.settle(); a.page.next(); await a.settle();
    expect(a.page.index()).toBe(2);
    a.page.open({ id: 's1' });
    a.f.destroy();

    from = '/sessions/s1?project=p1';
    calls.length = 0;
    const b = await show();
    expect(b.page.index()).toBe(2);
    expect(calls).toEqual(['after-after-start']);
    b.page.prev(); await b.settle();
    expect(calls.at(-1)).toBe('after-start'); // the earlier pages are still there
    b.f.destroy();

    global.set({ project: 'p1', env: 'prod' }); // a filter changed on the session page: page one
    expect((await show()).page.index()).toBe(0);
    global.set({ project: 'p1' });
    from = '/overview';
    expect((await show()).page.index()).toBe(0);
  });
});

describe('SessionsPage: visits happening now', () => {
  afterEach(() => vi.useRealTimers());
  async function mount(sessions: ReturnType<typeof vi.fn>, params: object = {}, replay: object = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: ObserveApi, useValue: { sessions } },
        { provide: Router, useValue: { navigate: vi.fn(), url: '/sessions', currentNavigation: () => null, lastSuccessfulNavigation: () => null } },
        { provide: ActivatedRoute, useValue: { queryParams: new BehaviorSubject(params) } },
        { provide: GlobalFilters, useValue: { value: signal({ project: 'p1' }), params: () => ({}) } },
        { provide: Workspace, useValue: { project: signal({ id: 'p1', settings: { replay } }), canWrite: () => true, can: () => true, restriction: () => null } },
        { provide: Toasts, useValue: { show: vi.fn() } },
        { provide: ReplayQueue, useValue: {} },
        { provide: FlagsApi, useValue: { list: () => new BehaviorSubject([]) } },
      ],
    });
    TestBed.overrideComponent(SessionsPage, { set: { template: '', imports: [] } });
    await TestBed.inject(I18n).ready;
    vi.useFakeTimers();
    const f = TestBed.createComponent(SessionsPage);
    const settle = async (ms = 0) => { f.detectChanges(); await vi.advanceTimersByTimeAsync(ms); f.detectChanges(); await vi.advanceTimersByTimeAsync(0); f.detectChanges(); };
    await settle();
    return { settle, page: f.componentInstance as unknown as { rows(): { id: string; live?: boolean }[]; topTri(): string[]; panelOpen(): boolean; list: { error(): unknown } } };
  }
  const row = (live: boolean) => ({ items: [{ id: 's1', startedAt: '2026-12-01T00:00:00Z', live }], nextCursor: null });

  it('reads the list again while a live visit is on it, keeps it when that fails, and stops once none is left', async () => {
    const answers: (() => unknown)[] = [() => row(true), () => { throw new Error('network'); }, () => row(false)];
    const sessions = vi.fn(async () => (answers.shift() ?? (() => row(false)))());
    const m = await mount(sessions);
    expect(m.page.rows().map((r) => r.live)).toEqual([true]);
    await m.settle(14_000);
    expect(sessions).toHaveBeenCalledTimes(1);
    await m.settle(1_000);
    expect(sessions).toHaveBeenCalledTimes(2);
    expect(m.page.list.error()).toBeUndefined();
    expect(m.page.rows()).toHaveLength(1);
    await m.settle(15_000);
    expect(m.page.rows().map((r) => r.live)).toEqual([false]);
    await m.settle(60_000);
    expect(sessions).toHaveBeenCalledTimes(3);
  });

  it('a plain list is not read again', async () => {
    const sessions = vi.fn(async () => row(false));
    const m = await mount(sessions);
    await m.settle(60_000);
    expect(sessions).toHaveBeenCalledTimes(1);
  });

  it('the chip: not offered when switched off, unless a link asks for it; alone it does not open the other filters', async () => {
    expect((await mount(vi.fn(async () => row(false)))).page.topTri()).toContain('live');
    for (const off of [{ live: false }, { enabled: false }]) { TestBed.resetTestingModule(); expect((await mount(vi.fn(async () => row(false)), {}, off)).page.topTri()).not.toContain('live'); }
    TestBed.resetTestingModule();
    const linked = await mount(vi.fn(async () => row(false)), { live: 'true' }, { live: false });
    expect(linked.page.topTri()).toContain('live');
    expect(linked.page.panelOpen()).toBe(false);
    TestBed.resetTestingModule();
    expect((await mount(vi.fn(async () => row(false)), { live: 'true', country: 'FR' })).page.panelOpen()).toBe(true);
  });
});
