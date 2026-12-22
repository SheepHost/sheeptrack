import { HttpErrorResponse } from '@angular/common/http';
import { WritableSignal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { SettingsApi } from '../settings/settings.api';
import { OrganizationPage, inviteErrorKey } from './organization.page';
import { AuditEntry, OrganizationApi, Usage } from './organization.api';
import { filterAudit } from './organization-audit';
import { dailySeries, usagePercents } from './organization-usage';

describe('inviteErrorKey', () => {
  const refused = (status: number, error?: string) => new HttpErrorResponse({ status, error: { error } });
  it('names the reasons the server gives, and falls back otherwise', () => {
    expect(inviteErrorKey(refused(409, 'already_member'))).toBe('org.alreadyMember');
    expect(inviteErrorKey(refused(402, 'seats_exhausted'))).toBe('org.seatsExhausted');
    expect(inviteErrorKey(refused(502))).toBe('org.inviteFailed');
    expect(inviteErrorKey(new Error('offline'))).toBe('org.inviteFailed');
  });
});

describe('dailySeries', () => {
  const base = { period: '2026-10', usage: { events: 3, replay_sessions: 0, replay_bytes: 0, flag_evaluations: 0, projects: 1 }, limits: {} };
  it('plots one value per day, missing counters as 0, replay volume in GB', () => {
    const u = { ...base, daily: [{ day: '2026-10-01', events: 2, replay_bytes: 2 * 1024 ** 3 }, { day: '2026-10-02' }] } as Usage;
    expect(dailySeries(u, 'events', 'en')).toEqual({ labels: ['Oct 1', 'Oct 2'], values: [2, 0] });
    expect(dailySeries(u, 'events', 'fr').labels).toEqual(['1 oct.', '2 oct.']);
    expect(dailySeries(u, 'replay_bytes', 'en').values).toEqual([2, 0]);
  });
  it('tolerates a server that does not send `daily`', () => {
    expect(dailySeries(base as Usage, 'events', 'en')).toEqual({ labels: [], values: [] });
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
        { provide: Workspace, useValue: { org: signal({ id: 'o1', role: 'owner' }), project: signal(null), orgs: signal([]), can: () => true, orgCan: () => true } },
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

  it('keeps the optimistic role of another member whose change is still in flight when a failure reloads the list', async () => {
    const gateBob = new Subject<unknown>();
    const { page, api } = await setup(() => of(null), () => of([alice, bob])); // every load, the reload included, shows Bob's OLD role (viewer): his change is not applied yet
    api.setRole.mockImplementation((_o: string, userId: string) => (userId === 'u2' ? gateBob : throwError(() => new Error('403'))));
    const bobDone = page.setRole(bob, 'admin'); // in flight
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'admin']);
    await page.setRole(alice, 'admin'); // fails, then reloads the members from the server
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'admin']); // Alice: server truth; Bob: still what he chose
    expect(page.roleBusy().has('u2')).toBe(true);
    gateBob.next({}); gateBob.complete(); await bobDone;
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'admin']);
    expect(page.roleBusy().size).toBe(0);
  });

  it('a failure of the other member still reloads the server truth for his row', async () => {
    const gateBob = new Subject<unknown>();
    const { page, api } = await setup(() => of(null), () => of([alice, bob]));
    api.setRole.mockImplementation((_o: string, userId: string) => (userId === 'u2' ? gateBob : throwError(() => new Error('403'))));
    const bobDone = page.setRole(bob, 'admin');
    await page.setRole(alice, 'admin');
    gateBob.error(new Error('500')); await bobDone;
    expect(page.members().map((m) => (m as { role: string }).role)).toEqual(['member', 'viewer']); // his own reload: no pending change left to reapply
  });
});

describe('OrganizationPage role select (real template)', () => {
  const alice = { userId: 'u1', email: 'a@x.io', name: 'Alice', role: 'member', createdAt: '' };

  async function mount(setRole: () => Observable<unknown>) {
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: { org: signal({ id: 'o1', role: 'owner' }), project: signal(null), orgs: signal([{ id: 'o1', name: 'Org', role: 'owner' }]), can: () => true, orgCan: () => true } },
        { provide: Auth, useValue: { tenancy: () => 'single' } },
        { provide: OrganizationApi, useValue: { get: () => of({}), members: () => of([alice]), invitations: () => of([]), setRole: vi.fn(setRole) } },
        { provide: SettingsApi, useValue: {} },
        { provide: Toasts, useValue: { show: vi.fn() } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        provideRouter([]),
      ],
    });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(OrganizationPage);
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    const select = () => (f.nativeElement as HTMLElement).querySelector<HTMLSelectElement>('select[aria-label]')!;
    return { f, select };
  }

  it('keeps the focused select enabled (focus kept) but busy while the change is in flight, and puts the shown role back if changed again', async () => {
    const gate = new Subject<unknown>();
    const { f, select } = await mount(() => gate);
    await vi.waitFor(() => { f.detectChanges(); expect(select()).not.toBeNull(); });
    select().focus();
    expect(document.activeElement).toBe(select());
    select().value = 'admin'; select().dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(select().disabled).toBe(false);
    expect(select().getAttribute('aria-disabled')).toBe('true');
    expect(select().getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(select());
    // A second choice while busy is refused and the select shows the current role again.
    select().value = 'viewer'; select().dispatchEvent(new Event('change'));
    f.detectChanges();
    expect(select().value).toBe('admin');
    expect((TestBed.inject(OrganizationApi) as unknown as { setRole: ReturnType<typeof vi.fn> }).setRole).toHaveBeenCalledTimes(1);
    gate.next({}); gate.complete(); await f.whenStable(); f.detectChanges();
    expect(select().hasAttribute('aria-disabled')).toBe(false);
    expect(select().hasAttribute('aria-busy')).toBe(false);
    expect(document.activeElement).toBe(select());
  });
});

describe('OrganizationPage.createOrg', () => {
  async function setup(refreshed: boolean) {
    const orgs = signal<{ id: string }[]>([]);
    const ws = { org: signal(null), project: signal(null), orgs, can: () => true, orgCan: () => true, refresh: vi.fn(async () => { if (refreshed) orgs.set([{ id: 'new' }]); }), selectOrg: vi.fn() };
    const toasts = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: ws },
        { provide: Auth, useValue: { tenancy: () => 'multi' } },
        { provide: OrganizationApi, useValue: { create: () => of({ id: 'new', name: 'Acme' }) } },
        { provide: SettingsApi, useValue: {} },
        { provide: Toasts, useValue: toasts },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    });
    TestBed.overrideComponent(OrganizationPage, { set: { template: '', imports: [] } });
    const i18n = TestBed.inject(I18n);
    await i18n.ready;
    const f = TestBed.createComponent(OrganizationPage);
    f.detectChanges();
    const page = f.componentInstance as unknown as { orgName: WritableSignal<string>; createOrg(e: Event): Promise<void> };
    page.orgName.set('Acme');
    return { page, ws, toasts, i18n };
  }

  it('selects the new organization once the reloaded list contains it', async () => {
    const { page, ws, toasts, i18n } = await setup(true);
    await page.createOrg(new Event('submit'));
    expect(ws.selectOrg).toHaveBeenCalledWith('new');
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('org.created'), 'success');
  });

  it('does not select an organization the list does not know when the reload failed silently, and says so', async () => {
    const { page, ws, toasts, i18n } = await setup(false);
    await page.createOrg(new Event('submit'));
    expect(ws.refresh).toHaveBeenCalledTimes(1);
    expect(ws.selectOrg).not.toHaveBeenCalled();
    expect(toasts.show).toHaveBeenCalledTimes(1);
    expect(toasts.show).toHaveBeenCalledWith(i18n.t('org.created.stale'), 'error');
    expect(i18n.t('org.created.stale')).not.toBe('org.created.stale'); // the key exists
    expect(page.orgName()).toBe(''); // created: a second submit must not create a duplicate
  });
});

describe('organization page: first tab from the address', () => {
  it('back from Stripe opens Plan whatever ?tab= says; a known ?tab= opens that tab; anything else opens Members', async () => {
    const { convertToParamMap } = await import('@angular/router');
    const { initialTab } = await import('./organization.page');
    const tab = (q: Record<string, string>) => initialTab(convertToParamMap(q));
    expect(tab({ billing: 'success' })).toBe('plan');
    expect(tab({ billing: '', tab: 'sso' })).toBe('plan');
    expect(tab({ tab: 'plan' })).toBe('plan');
    expect(tab({ tab: 'sso' })).toBe('sso');
    expect(tab({ tab: 'roles' })).toBe('roles');
    expect(tab({ tab: 'members' })).toBe('members');
    expect(tab({ tab: 'ROLES' })).toBe('members');
    expect(tab({ tab: '' })).toBe('members');
    expect(tab({})).toBe('members');
  });
});

describe('OrganizationPage invitations', () => {
  async function setup(link?: string) {
    const toasts = { show: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: Workspace, useValue: { org: signal({ id: 'o1', role: 'owner' }), project: signal(null), orgs: signal([]), can: () => true, orgCan: () => true } },
        { provide: Auth, useValue: { tenancy: () => 'single' } },
        { provide: OrganizationApi, useValue: { get: () => of({}), members: () => of([]), invitations: () => of([]), invite: () => of({ id: 'i1', link }), resendInvitation: () => of({ link }) } },
        { provide: SettingsApi, useValue: {} },
        { provide: Toasts, useValue: toasts },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    });
    TestBed.overrideComponent(OrganizationPage, { set: { template: '', imports: [] } });
    await TestBed.inject(I18n).ready;
    const page = TestBed.createComponent(OrganizationPage).componentInstance as any;
    page.email.set('kim@x.io');
    return { page, toasts };
  }

  it('without a mail server the link is shown, nothing claims to have been sent', async () => {
    const { page, toasts } = await setup('http://localhost/invitation/t');
    await page.invite(new Event('submit'));
    expect(page.link()).toEqual({ email: 'kim@x.io', url: 'http://localhost/invitation/t' });
    page.link.set(null);
    await page.resend({ id: 'i1', email: 'kim@x.io' });
    expect(page.link()).toEqual({ email: 'kim@x.io', url: 'http://localhost/invitation/t' });
    expect(toasts.show).not.toHaveBeenCalled();
  });

  it('with one, the usual confirmation and no link', async () => {
    const { page, toasts } = await setup();
    await page.invite(new Event('submit'));
    await page.resend({ id: 'i1', email: 'kim@x.io' });
    expect(page.link()).toBeNull();
    expect(toasts.show).toHaveBeenCalledTimes(2);
  });
});
