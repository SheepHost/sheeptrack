import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { Entitlements } from './entitlements';
import { OrganizationApi, SsoState } from './organization.api';
import { OrganizationSso, ssoErrorKey } from './organization-sso';

const err = (status: number) => new HttpErrorResponse({ status });

describe('ssoErrorKey', () => {
  it('tells apart what each refused call means', () => {
    expect(ssoErrorKey(err(402), 'save')).toBe('org.sso.moduleRequired');
    expect(ssoErrorKey(err(403), 'add')).toBe('org.sso.forbidden');
    expect(ssoErrorKey(err(400), 'save')).toBe('org.sso.invalidConnection');
    expect(ssoErrorKey(err(400), 'add')).toBe('org.sso.invalidDomain');
    expect(ssoErrorKey(err(409), 'add')).toBe('org.sso.domainTaken');
    expect(ssoErrorKey(err(409), 'verify')).toBe('org.sso.domainTaken');
    expect(ssoErrorKey(err(409), 'enforce')).toBe('org.sso.enforceNeeds');
    expect(ssoErrorKey(err(422), 'verify')).toBe('org.sso.txtMissing');
    expect(ssoErrorKey(err(404), 'remove')).toBe('org.sso.gone');
  });
  it('falls back to a generic message', () => {
    expect(ssoErrorKey(err(500), 'save')).toBe('org.sso.failed');
    expect(ssoErrorKey(err(422), 'save')).toBe('org.sso.failed');
    expect(ssoErrorKey(new Error('offline'), 'verify')).toBe('org.sso.failed');
    expect(ssoErrorKey(null, 'add')).toBe('org.sso.failed');
  });
});

describe('OrganizationSso without the module', () => {
  async function render(state: Partial<SsoState>, hosted = true) {
    const api = { sso: vi.fn(() => of({ moduleActive: false, connection: null, domains: [], ...state })) };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: OrganizationApi, useValue: api }, { provide: Entitlements, useValue: { locked: () => true, state: () => 'ready', hosted: () => hosted, license: () => null } }] });
    const f = TestBed.createComponent(OrganizationSso);
    f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', true);
    for (let i = 0; i < 3; i++) { f.detectChanges(); await new Promise((r) => setTimeout(r, 0)); }
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  }

  it('offers the plan when nothing was ever set up, instead of saying SSO keeps working', async () => {
    const el = await render({});
    expect(el.querySelector('[data-test="sso-unavailable"]')).not.toBeNull();
    expect(el.querySelector('[data-test="sso-inactive"]')).toBeNull();
  });

  it('asks for a licence key, not a plan, on a self-hosted instance', async () => {
    const el = await render({}, false);
    expect(el.querySelector('[data-test="gate-licence"]')).not.toBeNull();
    expect(el.querySelector('a')).toBeNull();
    TestBed.resetTestingModule();
    const old = await render({ connection: { issuer: 'https://id.example.com', clientId: 'c', enabled: true, hasSecret: true } as SsoState['connection'] }, false);
    expect(old.querySelector('[data-test="sso-inactive"] a')).toBeNull();
  });

  it('keeps showing a configuration left from an earlier plan', async () => {
    const el = await render({ connection: { issuer: 'https://id.example.com', clientId: 'c', enabled: true, hasSecret: true } as SsoState['connection'] });
    expect(el.querySelector('[data-test="sso-unavailable"]')).toBeNull();
    expect(el.querySelector('[data-test="sso-inactive"]')).not.toBeNull();
  });
});
