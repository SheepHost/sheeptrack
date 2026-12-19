import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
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
        { provide: Router, useValue: { navigate: vi.fn(), url: '/sessions' } },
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
});
