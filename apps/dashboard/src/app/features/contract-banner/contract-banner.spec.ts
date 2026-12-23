import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { ContractStatus, LegalApi } from '../legal/legal.api';
import { ContractStatusStore } from '../legal/contract-status';
import { ContractBanner } from './contract-banner';

const status = (over: Partial<ContractStatus> = {}): ContractStatus => ({ available: true, state: 'accept', version: '1', deadline: null, firstProject: false, ...over });

async function setup(s: ContractStatus | null, role = 'owner', tenancy = 'multi') {
  const org = signal<{ id: string; role: string } | null>({ id: 'o1', role });
  const api = { status: vi.fn((_: string) => (s ? of(s) : throwError(() => new Error('down')))) };
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: LegalApi, useValue: api }, { provide: Workspace, useValue: { org } }, { provide: Auth, useValue: { tenancy: () => tenancy } }] });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(ContractBanner);
  const settle = async () => { for (let i = 0; i < 3; i++) { f.detectChanges(); await f.whenStable(); } f.detectChanges(); };
  await settle();
  return { api, org, settle, el: f.nativeElement as HTMLElement, t: TestBed.inject(I18n).t, store: TestBed.inject(ContractStatusStore), shown: () => (f.nativeElement as HTMLElement).querySelector('[data-test=contract-banner]') !== null };
}

describe('ContractBanner', () => {
  beforeEach(() => { sessionStorage.clear(); localStorage.setItem('st.settings', '{"lang":"en"}'); }); // another file may have left French
  afterEach(() => localStorage.removeItem('st.settings'));

  it('is for owners who have something to accept, once they have a project', async () => {
    for (const [s, role, want] of [[status(), 'owner', true], [status({ state: 'renew' }), 'owner', true], [status(), 'admin', false], [status({ state: 'done' }), 'owner', false],
      [status({ state: 'none' }), 'owner', false], [status({ firstProject: true }), 'owner', false], [null, 'owner', false]] as const) {
      const b = await setup(s, role);
      expect(b.shown(), JSON.stringify([s, role])).toBe(want);
      TestBed.resetTestingModule();
    }
  });

  it('says the date only when one is announced', async () => {
    const a = await setup(status({ deadline: '2027-03-01' }));
    expect(a.el.textContent).toContain(a.t('contract.banner.deadline', { date: 'March 1, 2027' }));
    TestBed.resetTestingModule();
    const b = await setup(status());
    expect(b.el.textContent).not.toContain('Announced');
  });

  it('hidden for the session, and back for a new version', async () => {
    const a = await setup(status());
    a.el.querySelector('button')!.click(); await a.settle();
    expect(a.shown()).toBe(false);
    TestBed.resetTestingModule();
    expect((await setup(status())).shown()).toBe(false);
    TestBed.resetTestingModule();
    expect((await setup(status({ version: '2' }))).shown()).toBe(true);
  });

  it('asks nothing on a self-hosted instance, and never shows the state of another organization', async () => {
    const single = await setup(status(), 'owner', 'single');
    expect(single.api.status).not.toHaveBeenCalled();
    expect(single.store.pending()).toBe(false);
    TestBed.resetTestingModule();
    const m = await setup(status());
    m.api.status.mockReturnValue(of(status({ state: 'done' })));
    m.org.set({ id: 'o2', role: 'owner' });
    expect(m.store.pending()).toBe(true);
    await m.settle();
    expect([m.shown(), m.store.pending()]).toEqual([false, false]);
  });
});
