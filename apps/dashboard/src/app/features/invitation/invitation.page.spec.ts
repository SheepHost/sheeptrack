import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { InvitationPage, invitationErrorKey } from './invitation.page';

const err = (status: number, error: unknown = {}) => new HttpErrorResponse({ status, error });

describe('invitationErrorKey', () => {
  it('no seat left on the organization (402 seats_exhausted)', () => expect(invitationErrorKey(err(402, { error: 'seats_exhausted' }))).toBe('invitation.seatsExhausted'));
  it('enforced SSO is its own answer, other 403 stay "another e-mail"', () => {
    expect(invitationErrorKey(err(403, { ssoRequired: true }))).toBe('invitation.ssoRequired');
    expect(invitationErrorKey(err(403, { message: 'Forbidden' }))).toBe('invitation.otherEmail');
  });
  it('unknown link, account to sign in to, weak password, anything else', () => {
    expect(invitationErrorKey(err(401))).toBe('invitation.signInFirst');
    expect(invitationErrorKey(err(404))).toBe('invitation.invalid');
    expect(invitationErrorKey(err(400))).toBe('auth.passwordHint');
    expect(invitationErrorKey(err(402, { error: 'other' }))).toBe('auth.network');
    expect(invitationErrorKey(new Error('x'))).toBe('auth.network');
  });
});

describe('InvitationPage', () => {
  // Read through I18n: the language comes from the browser.
  const i18n = () => TestBed.inject(I18n), T = (k: string, p?: Record<string, string>) => i18n().t(k, p);
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const user = (email: string) => ({ user: { id: 'u', email }, organizations: [], currentOrganizationId: 'o1', tenancyMode: 'multi' as const });
  async function setup(answer: { status?: number; body?: object } = {}, email?: string) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController), nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    await TestBed.inject(I18n).ready;
    TestBed.inject(Auth).setMe(email ? user(email) : null);
    const f = TestBed.createComponent(InvitationPage), c = f.componentInstance as any;
    f.componentRef.setInput('token', 'tok'); f.detectChanges();
    http.expectOne('/api/v1/invitations/tok').flush(answer.body ?? { organization: 'Acme', email: 'kim@acme.example', state: 'open' }, { status: answer.status ?? 200, statusText: 'x' });
    await flush(); f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const accept = async (status: number, body: object) => {
      const p = c.accept(new Event('submit')), r = http.expectOne('/api/v1/invitations/accept');
      r.flush(body, { status, statusText: 'x' }); await p; f.detectChanges();
      return r.request.body;
    };
    return { f, c, el, http, nav, accept };
  }

  it('says who invites whom, and offers the sign-in that comes back here', async () => {
    const { el } = await setup();
    expect(el.textContent).toContain('Acme'); expect(el.textContent).toContain('kim@acme.example');
    expect(el.querySelector('form')).not.toBeNull();
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/login?redirect=%2Finvitation%2Ftok');
  });

  it('signed in with the invited address: one button, no password; then opens the organization joined', async () => {
    const { el, accept, nav } = await setup({}, 'kim@acme.example');
    expect(el.querySelector('form')).toBeNull();
    expect(await accept(200, user('kim@acme.example'))).toEqual({ token: 'tok', language: i18n().lang() });
    expect(nav).toHaveBeenCalledWith(['/overview'], { queryParams: { org: 'o1' } });
  });

  it('signed in with another address: says so and offers to sign out, staying on the page', async () => {
    const { f, c, el, http, nav } = await setup({}, 'other@x.example');
    expect(el.textContent).toContain('other@x.example');
    expect(el.querySelector('form')).toBeNull();
    const p = c.signOut(); http.expectOne('/api/v1/auth/logout').flush(null); await p; f.detectChanges();
    expect(el.querySelector('form')).not.toBeNull();
    expect(nav).not.toHaveBeenCalled();
  });

  it.each(['expired', 'accepted'])('%s: says it at once, with no form', async (state) => {
    const { el } = await setup({ body: { organization: 'Acme', email: 'kim@acme.example', state } });
    expect(el.textContent).toContain(T(`invitation.${state}`, { org: 'Acme' })); expect(el.querySelector('form')).toBeNull();
  });

  it('unknown link: says it at once; a server that does not answer can be retried', async () => {
    expect((await setup({ status: 404, body: {} })).el.textContent).toContain(T('invitation.invalid'));
    TestBed.resetTestingModule();
    const { el } = await setup({ status: 503, body: {} });
    expect(el.querySelector('button')?.textContent).toContain(T('verify.retry'));
  });

  it('an account exists for the address: explains it and offers the sign-in', async () => {
    const { c, el, accept } = await setup();
    c.password.set('correct-horse-battery');
    await accept(401, {});
    expect(el.textContent).toContain(T('invitation.signInFirst'));
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/login?redirect=%2Finvitation%2Ftok');
  });

  it('enforced SSO: a button to the SSO of the invited address, back to the invitation', async () => {
    const { c, el, accept } = await setup();
    c.password.set('correct-horse-battery');
    await accept(403, { ssoRequired: true });
    expect(el.querySelector('[data-testid=org-sso]')?.getAttribute('href')).toBe('/api/v1/auth/sso/login?email=kim%40acme.example&redirect=%2Finvitation%2Ftok');
  });
});
