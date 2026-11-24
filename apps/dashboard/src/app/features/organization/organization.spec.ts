import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { SettingsApi } from '../settings/settings.api';
import { OrganizationPage } from './organization.page';
import { AuditEntry, OrganizationApi, Usage } from './organization.api';
import { filterAudit } from './organization-audit';
import { dailySeries, usagePercents } from './organization-usage';

describe('dailySeries', () => {
  const base = { period: '2026-10', usage: { events: 3, replay_sessions: 0, replay_bytes: 0, flag_evaluations: 0, projects: 1 }, limits: {} };
  it('plots one value per day, missing counters as 0, replay volume in GB', () => {
    const u = { ...base, daily: [{ day: '2026-10-01', events: 2, replay_bytes: 2 * 1024 ** 3 }, { day: '2026-10-02' }] } as Usage;
    expect(dailySeries(u, 'events')).toEqual({ labels: ['10-01', '10-02'], values: [2, 0] });
    expect(dailySeries(u, 'replay_bytes').values).toEqual([2, 0]);
  });
  it('tolerates a server that does not send `daily`', () => {
    expect(dailySeries(base as Usage, 'events')).toEqual({ labels: [], values: [] });
  });
});

describe('usagePercents', () => {
  it('only reports metrics that have a limit', () => {
    const u = { period: '2026-10', usage: { events: 250, replay_sessions: 5, replay_bytes: 0, flag_evaluations: 9, projects: 1 }, limits: { events_per_month: 1000 } } as Usage;
    expect(usagePercents(u)).toEqual([{ key: 'events', pct: 25 }]);
  });
});

describe('filterAudit', () => {
  const rows = [
    { id: '1', actor: 'user:a', action: 'member.role', target: 'u2', metadata: { to: 'admin' }, ts: '' },
    { id: '2', actor: 'api_key:k', action: 'project.update', target: 'p1', metadata: {}, ts: '' },
  ] as AuditEntry[];
  it('filters by action and free text', () => {
    expect(filterAudit(rows, 'member.role', '')).toHaveLength(1);
    expect(filterAudit(rows, '', 'API_KEY')).toHaveLength(1);
    expect(filterAudit(rows, '', 'admin')[0].id).toBe('1');
  });
});

describe('OrganizationPage.setRole', () => {
  const alice = { userId: 'u1', email: 'a@x.io', name: 'Alice', role: 'member' }, bob = { userId: 'u2', email: 'b@x.io', name: 'Bob', role: 'viewer' };

  async function setup(setRole: () => Observable<unknown>, members: () => Observable<unknown[]>) {
    const toasts = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: { org: signal({ id: 'o1', role: 'owner' }), project: signal(null), orgs: signal([]) } },
        { provide: Auth, useValue: { tenancy: () => 'single' } },
        { provide: OrganizationApi, useValue: { get: () => of({}), members, invitations: () => of([]), setRole: vi.fn(setRole) } },
        { provide: SettingsApi, useValue: {} },
        { provide: Toasts, useValue: toasts },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    });
    TestBed.overrideComponent(OrganizationPage, { set: { template: '', imports: [] } });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(OrganizationPage);
    f.detectChanges();
    await f.whenStable();
    const page = f.componentInstance as unknown as { members: WritableSignal<unknown[]>; roleBusy: () => ReadonlySet<string>; setRole(m: unknown, r: string): Promise<void> };
    return { page, toasts, api: TestBed.inject(OrganizationApi) as unknown as { setRole: ReturnType<typeof vi.fn> } };
  }

  it('locks the row during the call, ignores a second change, and keeps the new role on success', async () => {
    const gate = new Subject<unknown>();
    const { page, api } = await setup(() => gate, () => of([alice, bob]));
    expect(page.members()).toHaveLength(2);
    const p = page.setRole(alice, 'admin');
    expect(page.roleBusy().has('u1')).toBe(true);
    expect((page.members()[0] as { role: string }).role).toBe('admin');
    await page.setRole(alice, 'viewer'); // second change while the first is in flight: ignored
    expect(api.setRole).toHaveBeenCalledTimes(1);
    gate.next({}); gate.complete();
    await p;
    expect(page.roleBusy().size).toBe(0);
    expect((page.members()[0] as { role: string }).role).toBe('admin');
  });

  it('reloads the members from the server after a failure instead of restoring a snapshot', async () => {
    let calls = 0;
    const { page, toasts } = await setup(() => throwError(() => new Error('403')), () => of(++calls === 1 ? [alice, bob] : [{ ...alice, role: 'member' }, { ...bob, role: 'admin' }]));
    // Bob was changed elsewhere meanwhile: the reload shows the server's truth for every row.
    await page.setRole(alice, 'admin');
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'admin']);
    expect(toasts.show).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(page.roleBusy().size).toBe(0);
  });

  it('puts the row back when the reload fails too', async () => {
    let calls = 0;
    const { page } = await setup(() => throwError(() => new Error('500')), () => (++calls === 1 ? of([alice, bob]) : throwError(() => new Error('down'))));
    await page.setRole(alice, 'admin');
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'viewer']);
    expect(page.roleBusy().size).toBe(0);
  });
});
