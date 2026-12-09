import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { Connectivity } from '../../core/api';
import { Workspace } from '../../core/workspace';
import { Entitlements } from './entitlements';
import { ModulesInfo, OrganizationApi } from './organization.api';

const settle = async () => { for (let i = 0; i < 5; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };
const mods = (m: Record<string, boolean>, license: ModulesInfo['license'] = null): ModulesInfo => ({ modules: m, license });

function setup(modules: () => unknown, billingEnabled = false) {
  const org = signal<{ id: string } | null>({ id: 'o1' });
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { org } },
      { provide: OrganizationApi, useValue: { modules, billing: () => of({ enabled: billingEnabled }) } },
    ],
  });
  return { org, ent: TestBed.inject(Entitlements), net: TestBed.inject(Connectivity) };
}

describe('Entitlements', () => {
  it('locks the modules the server says are off, and only those', async () => {
    const { ent } = setup(() => of(mods({ ai_replay: true, sso: false })));
    await settle();
    expect(ent.state()).toBe('ready');
    expect(ent.locked('sso')).toBe(true);
    expect(ent.locked('ai_replay')).toBe(false);
    expect(ent.locked('s3_export')).toBe(false); // not in the answer (older server): not locked
  });

  it('locks nothing while the list loads, and nothing when it cannot be read', async () => {
    const pending = new Subject<ModulesInfo>();
    const a = setup(() => pending);
    await settle();
    expect(a.ent.state()).toBe('loading');
    expect(a.ent.locked('sso')).toBe(false);
    TestBed.resetTestingModule();
    const b = setup(() => throwError(() => new Error('404')));
    await settle();
    expect(b.ent.state()).toBe('error');
    expect(b.ent.locked('sso')).toBe(false);
  });

  it('a self-hosted licence decides, with no billing: the card says licence, not plan', async () => {
    const { ent } = setup(() => of(mods({ ai_replay: false }, { status: 'expired', expiresAt: '2026-01-01T00:00:00Z' })), false);
    await settle();
    expect(ent.locked('ai_replay')).toBe(true);
    expect(ent.hosted()).toBe(false);
    expect(ent.license()?.status).toBe('expired');
  });

  it('hosted offer: the lock points to the plan', async () => {
    const { ent } = setup(() => of(mods({ sso: false })), true);
    await settle();
    expect(ent.hosted()).toBe(true);
  });

  it('a 402 module_required on any call locks that module even though the list said it was on', async () => {
    const { ent, net } = setup(() => of(mods({ ai_replay: true })));
    await settle();
    expect(ent.locked('ai_replay')).toBe(false);
    net.moduleRequired.set({ module: 'ai_replay', n: 1 });
    await settle();
    expect(ent.locked('ai_replay')).toBe(true);
    expect(ent.locked('sso')).toBe(false);
  });

  it('another organization starts from its own list: a refusal seen for the previous one is forgotten', async () => {
    const { ent, net, org } = setup(() => of(mods({ ai_replay: true })));
    await settle();
    net.moduleRequired.set({ module: 'ai_replay', n: 1 });
    await settle();
    expect(ent.locked('ai_replay')).toBe(true);
    org.set({ id: 'o2' });
    await settle();
    expect(ent.locked('ai_replay')).toBe(false);
  });
});
