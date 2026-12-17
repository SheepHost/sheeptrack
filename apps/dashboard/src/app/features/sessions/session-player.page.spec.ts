import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ObserveApi, ShareLink } from '../../core/api-observe';
import { Auth } from '../../core/auth';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { Entitlements } from '../organization/entitlements';
import { ReplayQueue } from './replay-queue';
import { SessionPlayerPage } from './session-player.page';

const flush = () => new Promise((r) => setTimeout(r, 0));
const share = (id: string): ShareLink => ({ id, token: 't' + id, url: `https://x/share/${id}`, expiresAt: null });

async function setup() {
  const gates: Subject<ShareLink>[] = [];
  const api = {
    createShare: vi.fn(() => new Promise<ShareLink>((res) => { const s = new Subject<ShareLink>(); gates.push(s); s.subscribe(res); })),
    deleteSession: vi.fn(() => new Promise<void>((res) => { dels.push(res); })),
    comments: async () => [], session: async () => ({}), chunks: async () => [], chunk: async () => ({}), markViewed: async () => undefined,
  };
  const dels: (() => void)[] = [];
  const project = signal({ project: 'p1', range: '7d' } as Record<string, unknown>);
  const navigate = vi.fn(async () => true);
  TestBed.configureTestingModule({
    providers: [
      { provide: ObserveApi, useValue: api },
      { provide: Router, useValue: { navigate, currentNavigation: () => null, lastSuccessfulNavigation: () => null, parseUrl: () => ({ queryParams: {} }) } },
      { provide: GlobalFilters, useValue: { value: project, params: () => ({}) } },
      { provide: Workspace, useValue: { org: signal({ id: 'o1' }), project: signal({ id: 'p1' }), isAdmin: () => true, canWrite: () => true } },
      { provide: Toasts, useValue: { show: vi.fn() } },
      { provide: Auth, useValue: {} },
      { provide: Entitlements, useValue: { state: () => 'ready', locked: () => false } },
      { provide: ReplayQueue, useValue: { clear: vi.fn(), state: () => 0, hasNext: () => false, autoplay: () => false } },
    ],
  });
  TestBed.overrideComponent(SessionPlayerPage, { set: { template: '', imports: [] } });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(SessionPlayerPage);
  f.componentRef.setInput('id', 'A');
  f.detectChanges(); await flush(); f.detectChanges();
  const page = f.componentInstance as unknown as { createLink(): Promise<void>; remove(): Promise<void>; link(): ShareLink | null; busy(): boolean };
  return { f, page, api, gates, dels, navigate };
}

describe('SessionPlayerPage', () => {
  it('the share link of session A is not shown once the page is on session B', async () => {
    const { f, page, gates } = await setup();
    const pending = page.createLink();
    f.componentRef.setInput('id', 'B'); f.detectChanges(); await flush();
    gates[0].next(share('of-A')); await pending; await flush();
    expect(page.link()).toBeNull();
    expect(page.busy()).toBe(false);
  });

  it('a link created for the session on screen is shown, and a second click while it is being created asks only once', async () => {
    const { page, api, gates } = await setup();
    const first = page.createLink(), second = page.createLink();
    expect(api.createShare).toHaveBeenCalledTimes(1);
    gates[0].next(share('of-A')); await Promise.all([first, second]);
    expect(page.link()?.id).toBe('of-A');
  });

  it('a double click on delete sends one request, and the navigation to the list happens once', async () => {
    const { page, api, dels, navigate } = await setup();
    const a = page.remove(), b = page.remove();
    expect(api.deleteSession).toHaveBeenCalledTimes(1);
    dels[0](); await Promise.all([a, b]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('a deletion answered after moving to another session does not pull the user back to the list', async () => {
    const { f, page, dels, navigate } = await setup();
    const pending = page.remove();
    f.componentRef.setInput('id', 'B'); f.detectChanges(); await flush();
    dels[0](); await pending;
    expect(navigate).not.toHaveBeenCalled();
  });
});
