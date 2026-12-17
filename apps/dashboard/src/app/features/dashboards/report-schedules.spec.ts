import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi, ReportSchedule } from '../../core/api-analytics';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Toasts } from '../../ui';
import { Entitlements } from '../organization/entitlements';
import { ReportSchedules, reportErrorKey, zoneList } from './report-schedules';

const flush = () => new Promise((r) => setTimeout(r, 0));
const sched = (id: string, over: Partial<ReportSchedule> = {}): ReportSchedule => ({
  id, dashboardId: 'd1', frequency: 'weekly', weekday: 1, hour: 8, timeZone: 'Europe/Paris', enabled: true, nextRunAt: '2026-12-21T07:00:00Z',
  lastAttemptAt: null, lastSentAt: null, lastError: null, createdAt: '2026-12-17T10:00:00Z',
  recipients: [{ userId: 'u1', email: 'me@example.com', name: null, unsubscribed: false }], ...over,
});
const PEOPLE = [{ userId: 'u1', email: 'me@example.com', name: null }, { userId: 'u2', email: 'ana@example.com', name: 'Ana' }];

interface Panel {
  schedules(): ReportSchedule[] | null; failed(): boolean; picked(): ReadonlySet<string>; formError(): string; testNote(): string; busy(): string | null;
  pick(id: string, on: boolean): void; save(e: Event): Promise<void>; test(): Promise<void>; toggle(s: ReportSchedule): Promise<void>; ask(s: ReportSchedule): void; remove(): Promise<void>;
  when(s: ReportSchedule): string; names(s: ReportSchedule): string; frequency: { set(v: 'weekly' | 'monthly'): void };
}

async function setup(api: Partial<Record<string, unknown>> = {}) {
  const toasts = { show: vi.fn() };
  const full = {
    reportSchedules: vi.fn(() => of([sched('s1')])),
    reportCandidates: vi.fn(() => of(PEOPLE)),
    createReportSchedule: vi.fn((_p: string, _d: string, b: object) => of(sched('new', b as Partial<ReportSchedule>))),
    updateReportSchedule: vi.fn((_p: string, _d: string, id: string, b: object) => of(sched(id, b as Partial<ReportSchedule>))),
    deleteReportSchedule: vi.fn(() => of(undefined)),
    testReport: vi.fn(() => of({ sent: true })),
    ...api,
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: AnalyticsApi, useValue: full },
      { provide: Auth, useValue: { user: signal({ id: 'u1', email: 'me@example.com' }) } },
      { provide: Entitlements, useValue: { locked: () => false } },
      { provide: Toasts, useValue: toasts },
    ],
  });
  TestBed.overrideComponent(ReportSchedules, { set: { template: '', imports: [] } });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(ReportSchedules);
  f.componentRef.setInput('projectId', 'p1');
  f.componentRef.setInput('dashboardId', 'd1');
  f.detectChanges();
  await flush();
  return { panel: f.componentInstance as unknown as Panel, api: full, toasts, f };
}
const submit = () => ({ preventDefault: vi.fn() }) as unknown as Event;

describe('reportErrorKey', () => {
  it('names the reasons the server stores and never shows an unknown code', () => {
    for (const c of ['send_failed', 'module_required', 'missed', 'no_recipients', 'dashboard_empty']) expect(reportErrorKey(c)).toBe('reports.err.' + c);
    expect(reportErrorKey('ECONNRESET 10.0.0.1')).toBe('reports.err.failed');
  });
});

describe('zoneList', () => {
  it('puts the browser zone first and always offers UTC, once each', () => {
    const z = zoneList('Pacific/Chatham');
    expect(z[0]).toBe('Pacific/Chatham');
    expect(z.filter((x) => x === 'UTC')).toHaveLength(1);
    expect(new Set(z).size).toBe(z.length);
    expect(zoneList('UTC').filter((x) => x === 'UTC')).toHaveLength(1);
  });
});

describe('ReportSchedules', () => {
  it('loads the schedules and the members, and ticks the signed-in person by default', async () => {
    const { panel, api } = await setup();
    expect(api.reportSchedules).toHaveBeenCalledWith('p1', 'd1');
    expect(panel.schedules()?.map((s) => s.id)).toEqual(['s1']);
    expect([...panel.picked()]).toEqual(['u1']);
  });

  it('says when a schedule runs and who gets it, marking people who unsubscribed', async () => {
    const { panel } = await setup();
    const weekly = panel.when(sched('a', { weekday: 3, hour: 9 }));
    expect(weekly).toContain('09:00');
    expect(weekly).toContain('Europe/Paris');
    expect(panel.when(sched('b', { frequency: 'monthly', weekday: null, hour: 0 }))).toContain('00:00');
    const names = panel.names(sched('c', { recipients: [{ userId: 'u1', email: 'a@x.test', name: 'Ana', unsubscribed: false }, { userId: 'u2', email: 'b@x.test', name: null, unsubscribed: true }] }));
    expect(names).toContain('Ana');
    expect(names).toContain('b@x.test');
    expect(names.match(/\(/g)).toHaveLength(1);
  });

  it('shows a retry when loading fails, but an empty list when the build has no such routes', async () => {
    const down = await setup({ reportSchedules: () => throwError(() => new HttpErrorResponse({ status: 500 })) });
    expect(down.panel.failed()).toBe(true);
    TestBed.resetTestingModule();
    const community = await setup({ reportSchedules: () => throwError(() => new HttpErrorResponse({ status: 404 })) });
    expect(community.panel.failed()).toBe(false);
    expect(community.panel.schedules()).toEqual([]);
  });

  it('refuses to save with nobody picked, without calling the server', async () => {
    const { panel, api } = await setup();
    panel.pick('u1', false);
    await panel.save(submit());
    expect(api.createReportSchedule).not.toHaveBeenCalled();
    expect(panel.formError()).not.toBe('');
  });

  it('saves a weekly schedule with a day, a monthly one without, and adds it to the list', async () => {
    const { panel, api, toasts } = await setup();
    panel.pick('u2', true);
    await panel.save(submit());
    const weekly = api.createReportSchedule.mock.calls[0][2] as Record<string, unknown>;
    expect(weekly).toMatchObject({ frequency: 'weekly', weekday: 1, hour: 8 });
    expect((weekly['recipients'] as string[]).sort()).toEqual(['u1', 'u2']);
    expect(panel.schedules()?.map((s) => s.id)).toEqual(['s1', 'new']);
    expect(toasts.show).toHaveBeenCalledWith(expect.any(String), 'success');
    panel.frequency.set('monthly');
    await panel.save(submit());
    expect('weekday' in (api.createReportSchedule.mock.calls[1][2] as object)).toBe(false);
  });

  it('shows the server\'s refusal (limit reached, bad recipient) in the form and keeps the list', async () => {
    const { panel } = await setup({ createReportSchedule: () => throwError(() => new HttpErrorResponse({ status: 400, error: { message: 'A dashboard can have 10 schedules at most' } })) });
    await panel.save(submit());
    expect(panel.formError()).toBe('A dashboard can have 10 schedules at most');
    expect(panel.schedules()).toHaveLength(1);
    expect(panel.busy()).toBeNull();
  });

  it('does not run a second save while the first is in flight', async () => {
    const gate = new Subject<ReportSchedule>();
    const { panel, api } = await setup({ createReportSchedule: vi.fn(() => gate) });
    const first = panel.save(submit());
    await panel.save(submit());
    expect(api.createReportSchedule).toHaveBeenCalledTimes(1);
    gate.next(sched('x')); gate.complete(); await first;
    expect(panel.busy()).toBeNull();
  });

  it('sends the test with the period and zone of the form and says where it went; too many tests read as a clear message', async () => {
    const { panel, api } = await setup();
    await panel.test();
    expect(api.testReport).toHaveBeenCalledWith('p1', 'd1', { frequency: 'weekly', timeZone: expect.any(String) });
    expect(panel.testNote()).toContain('me@example.com');
    TestBed.resetTestingModule();
    const limited = await setup({ testReport: () => throwError(() => new HttpErrorResponse({ status: 429, error: { message: 'Too many test mails: try again in 120 s' } })) });
    await limited.panel.test();
    expect(limited.panel.testNote()).toBe('');
    expect(limited.panel.formError()).toBe(TestBed.inject(I18n).t('reports.testTooMany'));
  });

  it('pauses and resumes through the server\'s answer, and deletes after the confirmation', async () => {
    const { panel, api } = await setup();
    await panel.toggle(panel.schedules()![0]);
    expect(api.updateReportSchedule).toHaveBeenCalledWith('p1', 'd1', 's1', { enabled: false });
    expect(panel.schedules()![0].enabled).toBe(false);
    await panel.remove(); // nothing asked yet: nothing deleted
    expect(api.deleteReportSchedule).not.toHaveBeenCalled();
    panel.ask(panel.schedules()![0]);
    await panel.remove();
    expect(api.deleteReportSchedule).toHaveBeenCalledWith('p1', 'd1', 's1');
    expect(panel.schedules()).toEqual([]);
  });

  it('treats a schedule already deleted elsewhere as gone, and reports any other failure', async () => {
    const gone = await setup({ deleteReportSchedule: () => throwError(() => new HttpErrorResponse({ status: 404 })) });
    gone.panel.ask(gone.panel.schedules()![0]);
    await gone.panel.remove();
    expect(gone.panel.schedules()).toEqual([]);
    expect(gone.toasts.show).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const broken = await setup({ deleteReportSchedule: () => throwError(() => new HttpErrorResponse({ status: 500 })) });
    broken.panel.ask(broken.panel.schedules()![0]);
    await broken.panel.remove();
    expect(broken.panel.schedules()).toHaveLength(1);
    expect(broken.toasts.show).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('drops the answer of a dashboard that is no longer on screen', async () => {
    const slow = new Subject<ReportSchedule[]>();
    const calls: string[] = [];
    const { f, panel } = await setup({ reportSchedules: vi.fn((_p: string, d: string) => { calls.push(d); return d === 'd1' ? slow : of([sched('other')]); }) });
    f.componentRef.setInput('dashboardId', 'd2');
    f.detectChanges(); await flush();
    expect(panel.schedules()?.map((s) => s.id)).toEqual(['other']);
    slow.next([sched('stale')]); slow.complete(); await flush();
    expect(panel.schedules()?.map((s) => s.id)).toEqual(['other']);
    expect(calls).toEqual(['d1', 'd2']);
  });
});
