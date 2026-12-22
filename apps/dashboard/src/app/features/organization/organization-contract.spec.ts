import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { ContractStatusStore } from '../legal/contract-status';
import { Acceptance, LegalApi, OrgContract, SupportGrant } from '../legal/legal.api';
import { OrganizationContract } from './organization-contract';
import { OrganizationSupport } from './organization-support';

const doc = (language: 'fr' | 'en', version: string) => ({ language, version, date: '2027-01-15', text: `---\nversion: "${version}"\ndate: 2027-01-15\n---\n\n# Title ${language} ${version}\n\n<img src=x onerror=alert(1)>`, sha256: `${language}-${version}` });
const accepted = (id: string, version: string): Acceptance => ({ id, version, documentDate: '2027-01-15', language: 'fr', textSha256: 'x', legalName: 'Dupuy SARL', address: '1 rue du Bac', registrationNumber: null, country: 'FR',
  signatoryName: 'Anne', signatoryTitle: 'Gérante', userName: null, userEmail: 'anne@x.io', userRole: 'owner', organizationName: 'Dupuy', acceptedAt: '2027-02-01T10:00:00Z' });
const contract = (version: string, acceptances: Acceptance[] = [], over: object = {}): OrgContract =>
  ({ available: true, problem: null, documents: { fr: doc('fr', version), en: doc('en', version) }, acceptances, upToDate: acceptances[0]?.version === version, ...over });

async function setup(first: OrgContract, over: Record<string, unknown> = {}, owner = true) {
  const api = { contract: vi.fn((_: string) => of(first)), subprocessors: vi.fn(() => of({ items: [] })), accept: vi.fn((_id: string, _b: object) => of({ id: 'a1', mailedTo: 'anne@x.io' as string | null })), textUrl: (o: string, a: string) => `/text/${o}/${a}`, ...over };
  const status = { load: vi.fn(async () => null) };
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: LegalApi, useValue: api }, { provide: ContractStatusStore, useValue: status }, { provide: Workspace, useValue: { projects: signal([]) } }, { provide: GlobalFilters, useValue: { params: () => ({}), value: signal({}) } }] });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(OrganizationContract);
  f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', owner);
  const settle = async () => { for (let i = 0; i < 3; i++) { f.detectChanges(); await f.whenStable(); } f.detectChanges(); };
  await settle();
  const c = f.componentInstance as any, el = f.nativeElement as HTMLElement, t = TestBed.inject(I18n).t;
  const fillIn = () => { c.legalName.set(' Dupuy SARL '); c.address.set('1 rue du Bac'); c.country.set('FR'); c.signatory.set('Anne'); c.position.set('Gérante'); c.authorized.set(true); };
  return { api, status, f, c, el, t, settle, fillIn, submit: async () => { await c.accept(new Event('submit')); await settle(); } };
}

describe('OrganizationContract', () => {
  it('shows nothing when the instance offers no contract', async () => {
    const { el } = await setup({ available: false });
    expect(el.textContent!.trim()).toBe('');
  });

  it('a draft can be read, not accepted; its HTML stays text', async () => {
    const { el, t } = await setup(contract('2027-draft', [], { problem: 'draft' }));
    expect(el.textContent).toContain('Title en 2027-draft');
    expect(el.textContent).not.toContain('version: "2027-draft"');
    expect(el.textContent).toContain(t('org.privacy.draft'));
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('img')).toBeNull();
  });

  it('an admin reads and is told who accepts', async () => {
    const { el } = await setup(contract('1'), {}, false);
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('[data-test=dpa-ask-owner]')).not.toBeNull();
  });

  it('sends nothing while a field or the box is missing, then exactly what is on screen', async () => {
    const { api, status, c, el, t, submit, fillIn } = await setup(contract('1'));
    await submit();
    expect(api.accept).not.toHaveBeenCalled();
    expect(el.querySelectorAll('.err').length).toBe(6); // five fields and the box
    fillIn(); c.address.set('   ');
    await submit();
    expect(api.accept).not.toHaveBeenCalled();
    fillIn(); c.choose('fr'); // another text on screen: the box is ticked again
    await submit();
    expect(api.accept).not.toHaveBeenCalled();
    fillIn(); api.contract.mockReturnValue(of(contract('1', [accepted('a1', '1')])));
    await submit();
    expect(api.accept).toHaveBeenCalledTimes(1);
    expect(api.accept.mock.calls[0]).toEqual(['o1', { language: 'fr', sha256: 'fr-1', previousId: null, legalName: 'Dupuy SARL', address: '1 rue du Bac', country: 'FR', signatoryName: 'Anne', signatoryTitle: 'Gérante', authorized: true }]);
    expect(el.textContent).toContain(t('org.privacy.done.mailed', { email: 'anne@x.io' }));
    expect(status.load).toHaveBeenCalledWith('o1');
    expect(el.querySelector('form')).toBeNull();
  });

  it('a new version: both are shown, the company is filled in again, and the last acceptance is named', async () => {
    const { api, c, el, t, submit } = await setup(contract('2', [accepted('a1', '1')]));
    expect(el.textContent).toContain(t('org.privacy.renew', { version: '2', old: '1' }));
    expect(el.querySelector('a[href="/text/o1/a1"]')).not.toBeNull();
    c.authorized.set(true);
    await submit();
    expect(api.accept.mock.calls[0][1]).toMatchObject({ previousId: 'a1', legalName: 'Dupuy SARL', sha256: 'en-2' });
  });

  it('the text changed while it was read: the new one is shown, what was typed stays, the box has to be ticked again', async () => {
    const { api, c, el, t, submit, fillIn } = await setup(contract('1'), { accept: vi.fn(() => throwError(() => new HttpErrorResponse({ status: 409, error: { error: 'dpa_changed' } }))) });
    fillIn(); api.contract.mockReturnValue(of(contract('2')));
    await submit();
    expect(el.textContent).toContain(t('org.privacy.err.changed'));
    expect(el.textContent).toContain('Title en 2');
    expect([c.signatory(), c.authorized()]).toEqual(['Anne', false]);
  });

  it('switched off by the operator: the signed copies are still listed', async () => {
    const { el, t } = await setup(contract('1', [accepted('a1', '1')], { problem: 'missing', documents: { fr: null, en: null }, upToDate: false }));
    expect(el.textContent).toContain(t('org.privacy.unpublished'));
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('a[href="/legal/signed/o1/a1"]')).not.toBeNull();
  });

  it('a failed load can be retried', async () => {
    const { el, api, settle } = await setup(contract('1'), { contract: vi.fn().mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 }))).mockReturnValue(of(contract('1'))) });
    el.querySelector<HTMLButtonElement>('st-load-error button')!.click();
    await settle();
    expect(api.contract).toHaveBeenCalledTimes(2);
    expect(el.querySelector('form')).not.toBeNull();
  });
});

describe('OrganizationSupport', () => {
  const grant: SupportGrant = { id: 'g1', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), revokedAt: null, createdAt: '' };
  async function support(list: SupportGrant[], owner = true, over: Record<string, unknown> = {}) {
    const api = { supportGrants: vi.fn(() => of(list)), grantSupport: vi.fn(() => of(grant)), withdrawSupport: vi.fn(() => of(undefined)), ...over }, toasts = { show: vi.fn() };
    TestBed.configureTestingModule({ providers: [{ provide: LegalApi, useValue: api }, { provide: Toasts, useValue: toasts }] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(OrganizationSupport);
    f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', owner);
    const settle = async () => { f.detectChanges(); await f.whenStable(); f.detectChanges(); };
    await settle();
    return { api, toasts, c: f.componentInstance as any, el: f.nativeElement as HTMLElement, t: TestBed.inject(I18n).t, i18n: TestBed.inject(I18n), settle };
  }

  it('gives access for the chosen time, then shows its end and the withdraw button', async () => {
    const { api, c, el, t, i18n, settle } = await support([]);
    expect(el.textContent).toContain(t('support.access.none'));
    c.hours.set('4'); api.supportGrants.mockReturnValue(of([grant]));
    await c.grant(); await settle();
    expect(api.grantSupport).toHaveBeenCalledWith('o1', 4);
    expect(el.textContent).toContain(t('support.access.until', { date: i18n.date(grant.expiresAt) }));
    api.supportGrants.mockReturnValue(of([{ ...grant, revokedAt: 'x' }]));
    el.querySelector<HTMLButtonElement>('li button')!.click(); await settle(); await settle();
    expect(api.withdrawSupport).toHaveBeenCalledWith('o1', 'g1');
    expect(el.textContent).toContain(t('support.access.none'));
  });

  it('an admin sees the end time without any button', async () => {
    const { el, t } = await support([grant], false);
    expect(el.querySelector('section button')).toBeNull();
    expect(el.textContent).toContain(t('support.access.ownerOnly'));
  });

  it('already withdrawn by someone else is not an error, another failure is', async () => {
    const fail = (status: number) => ({ withdrawSupport: vi.fn(() => throwError(() => new HttpErrorResponse({ status }))) });
    const a = await support([grant], true, fail(404)); await a.c.withdraw(grant);
    expect(a.toasts.show).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const b = await support([grant], true, fail(500)); await b.c.withdraw(grant);
    expect(b.toasts.show).toHaveBeenCalledWith(b.t('support.access.withdrawFailed'), 'error');
  });
});
