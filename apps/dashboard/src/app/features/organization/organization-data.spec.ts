import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { OrganizationData, exportErrorKey } from './organization-data';
import { DeletionStatus, OrganizationApi } from './organization.api';

const idle: DeletionStatus = { pending: false, requestedAt: null, scheduledAt: null, graceDays: 14 };
const pending: DeletionStatus = { pending: true, requestedAt: '2026-12-22T10:00:00Z', scheduledAt: '2027-01-05T10:00:00Z', graceDays: 14 };
const err = (status: number) => throwError(() => new HttpErrorResponse({ status }));

async function setup(over: Record<string, unknown> = {}, tenancy: 'single' | 'multi' = 'multi') {
  const api = {
    exports: vi.fn((_id: string) => of([{ id: '20261222-abc', bytes: 2048, createdAt: '2026-12-22T09:00:00Z' }])), deletion: vi.fn((_id: string) => of(idle)), createExport: vi.fn(() => of({ id: 'x', bytes: 1 })),
    exportUrl: (id: string, x: string) => `/api/v1/organizations/${id}/exports/${x}`, requestDeletion: vi.fn(() => of({ pending: true, requestedAt: pending.requestedAt, scheduledAt: pending.scheduledAt })), cancelDeletion: vi.fn(() => of(undefined)), ...over,
  };
  TestBed.configureTestingModule({ providers: [{ provide: OrganizationApi, useValue: api }, { provide: Auth, useValue: { tenancy: () => tenancy } }] });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(OrganizationData), changed = vi.fn();
  f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('orgName', 'Acme');
  f.componentInstance.changed.subscribe(changed);
  const settle = async () => { f.detectChanges(); await f.whenStable(); f.detectChanges(); };
  await settle();
  const t = TestBed.inject(I18n).t, el = f.nativeElement as HTMLElement;
  const has = (id: string) => el.querySelector(`[aria-labelledby=${id}]`) !== null;
  return { api, f, c: f.componentInstance as any, el, t, has, changed, settle };
}

describe('OrganizationData', () => {
  it('lists the archives with a link the browser downloads', async () => {
    const { el } = await setup();
    const a = el.querySelector<HTMLAnchorElement>('.files a')!;
    expect(a.getAttribute('href')).toBe('/api/v1/organizations/o1/exports/20261222-abc');
    expect(a.hasAttribute('download')).toBe(true);
  });

  it('an export that is refused or cut says why, and the list is read again', async () => {
    const { api, c, el, t, settle } = await setup({ createExport: () => err(504) });
    await c.create(); await settle();
    expect(el.textContent).toContain(t('org.data.pending'));
    expect(api.exports).toHaveBeenCalledTimes(2);
    const key = (s: number) => exportErrorKey(new HttpErrorResponse({ status: s }));
    expect([409, 429, 0, 502, 500].map(key)).toEqual(['org.data.running', 'org.data.busy', 'org.data.pending', 'org.data.pending', 'org.data.failed']);
  });

  it('an archive that stops at the event limit says so', async () => {
    const { c, el, t, settle } = await setup({ createExport: () => of({ id: 'x', bytes: 1, eventsTruncated: true }) });
    await c.create(); await settle();
    expect(el.textContent).toContain(t('org.data.truncated'));
  });

  it('schedules the deletion, then offers to cancel it', async () => {
    const { c, el, t, changed, settle } = await setup();
    expect(el.textContent).toContain(t('org.data.deleteHint', { days: 14 }));
    await c.remove(); await settle();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain(t('org.data.deleteCancel'));
    await c.cancel(); await settle();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(el.textContent).not.toContain(t('org.data.deleteCancel'));
  });

  it('an active subscription blocks the deletion with its reason', async () => {
    const { c, el, t, changed, settle } = await setup({ requestDeletion: () => err(409) });
    await c.remove(); await settle();
    expect(el.textContent).toContain(t('org.data.deleteSub'));
    expect(changed).not.toHaveBeenCalled();
  });

  it('single-organization instance: no deletion offered (nothing could replace it), but a scheduled one can be cancelled', async () => {
    expect((await setup({}, 'single')).has('org-delete')).toBe(false);
    TestBed.resetTestingModule();
    expect((await setup({ deletion: () => of(pending) }, 'single')).has('org-delete')).toBe(true);
  });

  it('a slow answer for the previous organization does not land on the next one', async () => {
    const slow = new Subject<DeletionStatus>();
    const { f, has, settle } = await setup({ deletion: (id: string) => (id === 'o1' ? slow : of(idle)) });
    f.componentRef.setInput('orgId', 'o2'); await settle();
    slow.next(pending); slow.complete(); await settle();
    expect((f.componentInstance as any).deletion()).toEqual(idle);
    expect(has('org-delete')).toBe(true);
  });
});
