import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, convertToParamMap, provideRouter } from '@angular/router';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { GOOGLE_NOTICES, LoginPage, SSO_NOTICES, authErrorKey, ssoNoticeKey } from './login.page';
import { guestGuard } from './login.routes';

const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const };

describe('LoginPage opened from a sign-up link', () => {
  async function open(signupAllowed: boolean, create?: string) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(LoginPage), i18n = TestBed.inject(I18n);
    if (create) f.componentRef.setInput('create', create);
    f.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/v1/auth/config').flush({ signupAllowed, oidcEnabled: false, tenancyMode: 'multi' });
    await i18n.ready; await f.whenStable(); f.detectChanges();
    return { text: f.nativeElement.textContent as string, i18n };
  }
  it('shows the account form', async () => {
    const { text, i18n } = await open(true, '1');
    expect(text).toContain(i18n.t('auth.signup.title'));
  });
  it('says that sign-ups are closed and keeps the login form', async () => {
    const { text, i18n } = await open(false, '1');
    expect(text).toContain(i18n.t('auth.signup.closed'));
    expect(text).toContain(i18n.t('auth.login.submit'));
  });
  it('stays the login form without the link, whether or not sign-ups are open', async () => {
    const { text, i18n } = await open(false);
    expect(text).not.toContain(i18n.t('auth.signup.closed'));
    expect(text).toContain(i18n.t('auth.login.title'));
  });
});

describe('LoginPage sign-up', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController), nav = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const f = TestBed.createComponent(LoginPage), c = f.componentInstance as any;
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: true, oidcEnabled: false, tenancyMode: 'multi' });
    c.signup.set(true); c.email.set('a@b.c'); c.password.set('correct-horse-battery');
    return { f, c, http, nav, auth: TestBed.inject(Auth) };
  }

  it('with e-mail verification there is no session: shows the check-your-inbox step instead of redirecting to /projects', async () => {
    const { f, c, http, nav, auth } = setup();
    await TestBed.inject(I18n).ready;
    const p = c.submit(new Event('submit'));
    http.expectOne('/api/v1/auth/signup').flush({ verificationRequired: true, email: 'a@b.c' }, { status: 201, statusText: 'Created' });
    await p; f.detectChanges();
    expect(nav).not.toHaveBeenCalled();
    expect(auth.user()).toBeUndefined();
    expect(f.nativeElement.textContent).toContain('a@b.c');
    expect(f.nativeElement.querySelector('form')).toBeNull();
  });

  it('without verification the session is set and /projects opens', async () => {
    const { c, http, nav, auth } = setup();
    const p = c.submit(new Event('submit'));
    http.expectOne('/api/v1/auth/signup').flush(me, { status: 201, statusText: 'Created' });
    await p;
    expect(auth.user()).toEqual(me.user);
    expect(nav).toHaveBeenCalledWith('/projects');
  });

  it('a login refused for an unverified e-mail offers the same step', async () => {
    const { c, http, nav } = setup();
    c.signup.set(false);
    const p = c.submit(new Event('submit'));
    http.expectOne('/api/v1/auth/login').flush({ emailNotVerified: true }, { status: 403, statusText: 'Forbidden' });
    await p;
    expect(nav).not.toHaveBeenCalled();
    expect(c.verify()).toBe('a@b.c');
    expect(c.errors()).toEqual({});
  });

  it('hides the SSO button unless the server enables OIDC', () => {
    const { f } = setup();
    expect(f.nativeElement.querySelector('a.wide')).toBeNull();
  });

  it('offers a "forgot password" link on login only, carrying the typed address', () => {
    const { f, c } = setup();
    c.signup.set(false); f.detectChanges();
    const a = f.nativeElement.querySelector('a.forgot') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/login/forgot-password?email=a@b.c');
    c.signup.set(true); f.detectChanges();
    expect(f.nativeElement.querySelector('a.forgot')).toBeNull();
  });
});

describe('LoginPage after an SSO sign-in that was refused', () => {
  async function setup(sso?: string, redirect?: string, config: object = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(LoginPage);
    if (sso) f.componentRef.setInput('sso', sso);
    if (redirect) f.componentRef.setInput('redirect', redirect);
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: true, oidcEnabled: false, tenancyMode: 'multi', ...config });
    await TestBed.inject(I18n).ready;
    f.detectChanges();
    return f;
  }

  it('says there is no free seat, as an alert, above the login form', async () => {
    const f = await setup('seats_exhausted');
    const notice = f.nativeElement.querySelector('p.notice[role="alert"]') as HTMLElement;
    expect(notice.textContent).toContain('no free seat');
    expect(f.nativeElement.querySelector('form')).not.toBeNull();
  });

  it('shows nothing without the reason, or for a reason it does not know', async () => {
    expect((await setup()).nativeElement.querySelector('p.notice')).toBeNull();
    TestBed.resetTestingModule();
    expect((await setup('whatever')).nativeElement.querySelector('p.notice')).toBeNull();
  });
});

describe('LoginPage messages', () => {
  const E = (k: string) => TestBed.inject(I18n).t(k);
  async function setup(config: object = {}, inputs: Record<string, string> = {}) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController), f = TestBed.createComponent(LoginPage), c = f.componentInstance as any;
    for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v);
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: true, oidcEnabled: true, tenancyMode: 'multi', ...config });
    await TestBed.inject(I18n).ready; f.detectChanges();
    const submit = async (status?: number, body: object = {}) => {
      const p = c.submit(new Event('submit'));
      if (status) http.expectOne((r) => /auth\/(login|signup)$/.test(r.url)).flush(body, { status, statusText: 'x' });
      await p; f.detectChanges();
    };
    return { f, c, http, submit, el: f.nativeElement as HTMLElement };
  }

  it('puts each message under its own field, before anything is sent', async () => {
    const { c, submit } = await setup();
    await submit();
    expect(c.errors()).toEqual({ email: E('auth.required'), password: E('auth.required') });
    c.signup.set(true); c.email.set('nope'); c.password.set('short'); c.name.set('x'.repeat(101)); c.orgName.set('x'.repeat(101));
    await submit();
    expect(c.errors()).toEqual({ email: E('org.emailInvalid'), password: E('auth.passwordHint'), name: E('auth.nameTooLong'), org: E('auth.nameTooLong') });
  });

  it('a refused sign-up names the field, never "wrong e-mail or password"', async () => {
    const { c, submit } = await setup();
    c.signup.set(true); c.email.set(' a@b.c '); c.password.set('correct-horse-battery');
    await submit(400, { message: 'Disposable e-mail addresses are not accepted' });
    expect(c.errors()).toEqual({ email: E('auth.emailRefused') });
    await submit(400, { message: ['email must be an email'] });
    expect(c.errors()).toEqual({ email: E('org.emailInvalid') });
  });

  it('sends the address without its surrounding spaces, and the language of the page', async () => {
    const { c, http } = await setup();
    c.signup.set(true); c.email.set(' a@b.c '); c.password.set('correct-horse-battery');
    void c.submit(new Event('submit'));
    expect(http.expectOne('/api/v1/auth/signup').request.body).toMatchObject({ email: 'a@b.c', language: TestBed.inject(I18n).lang() });
  });

  it('enforced organization SSO: a button to the SSO of the typed address that keeps the page to open, instead of the instance button', async () => {
    const { c, el, submit } = await setup({}, { redirect: '/flags?org=1' });
    expect(el.querySelector('a.wide')?.getAttribute('href')).toBe('/api/v1/auth/oidc/login?redirect=%2Fflags%3Forg%3D1');
    c.email.set('kim+a@corp.example'); c.password.set('whatever');
    await submit(403, { ssoRequired: true });
    const links = [...el.querySelectorAll('a.wide')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/api/v1/auth/sso/login?email=kim%2Ba%40corp.example&redirect=%2Fflags%3Forg%3D1']);
    c.email.set('');
    const click = new Event('click', { cancelable: true });
    c.checkEmail(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it('an organization of the instance has its own SSO: the button is there before any password, and needs the address', async () => {
    const { f, c, http, el } = await setup({ orgSsoEnabled: true }, { redirect: '/flags' });
    const labels = () => [...el.querySelectorAll('a.wide')].map((a) => a.textContent!.trim());
    expect(labels()).toEqual([E('auth.oidc'), E('auth.ssoOrg')]);
    const click = new Event('click', { cancelable: true });
    c.checkEmail(click); f.detectChanges();
    expect(click.defaultPrevented).toBe(true);
    expect(c.errors()).toEqual({ email: E('auth.ssoEmailFirst') });
    c.email.set('kim@corp.example'); f.detectChanges();
    expect(el.querySelector('[data-testid=org-sso]')!.getAttribute('href')).toBe('/api/v1/auth/sso/login?email=kim%40corp.example&redirect=%2Fflags');
    const again = new Event('click', { cancelable: true });
    c.checkEmail(again);
    expect(again.defaultPrevented).toBe(false);
    c.signup.set(true); f.detectChanges();
    expect(labels()).toEqual([]);
    http.verify();
  });

  it('without an instance provider the organization button has the plain SSO label', async () => {
    const { el } = await setup({ oidcEnabled: false, orgSsoEnabled: true });
    expect([...el.querySelectorAll('a.wide')].map((a) => a.textContent!.trim())).toEqual([E('auth.oidc')]);
  });

  it('Google as the instance provider: its button on both forms, with the page to open, in place of the SSO one', async () => {
    const { f, c, el } = await setup({ oidcProvider: 'google', orgSsoEnabled: true }, { redirect: '/flags' });
    const google = () => el.querySelector<HTMLAnchorElement>('[data-testid=google]');
    expect(google()!.textContent!.trim()).toBe(E('auth.google'));
    expect(google()!.getAttribute('href')).toBe('/api/v1/auth/oidc/login?redirect=%2Fflags');
    expect([...el.querySelectorAll('a.wide')].map((a) => a.textContent!.trim())).toEqual([E('auth.ssoOrg')]);
    c.signup.set(true); f.detectChanges();
    expect(google()).not.toBeNull();
    expect(el.querySelector('a.wide')).toBeNull();
    c.ssoAsked.set(true); f.detectChanges(); // the organization enforces its own SSO: only that way in
    expect(google()).toBeNull();
  });

  it('no Google button for another provider, nor when the server has no provider', async () => {
    for (const config of [{}, { oidcProvider: null }, { oidcEnabled: false, oidcProvider: 'google' }]) {
      const { el } = await setup(config);
      expect(el.querySelector('[data-testid=google]'), JSON.stringify(config)).toBeNull();
      TestBed.resetTestingModule();
    }
  });

  it('a refusal names Google only when the server says the sign-in went through it', async () => {
    const { el } = await setup({ oidcProvider: 'google' }, { sso: 'account_exists', provider: 'google' });
    expect(el.querySelector('p[role=alert]')!.textContent).toBe(E('auth.google.account_exists'));
    TestBed.resetTestingModule();
    const org = await setup({ oidcProvider: 'google' }, { sso: 'account_exists' }); // the organization's SSO shares the code
    expect(org.el.querySelector('p[role=alert]')!.textContent).toBe(E('auth.sso.account_exists'));
  });

  it('confirmation step: "back" returns to sign in, a failed resend does not say it was sent', async () => {
    const { f, c, http, el } = await setup();
    c.signup.set(true); c.verify.set('a@b.c'); f.detectChanges();
    const p = c.resend('a@b.c');
    http.expectOne((r) => r.url.includes('resend')).flush({}, { status: 503, statusText: 'x' });
    await p; f.detectChanges();
    expect(c.resent()).toBe(false);
    expect(el.textContent).toContain(E('auth.network'));
    [...el.querySelectorAll('button')].at(-1)!.click(); f.detectChanges();
    expect(c.verify()).toBeNull(); expect(c.signup()).toBe(false);
  });

  it('confirmation step without a mail server: does not claim an e-mail was sent, offers no resend', async () => {
    const { f, c, el } = await setup({ mailConfigured: false });
    c.verify.set('a@b.c'); f.detectChanges();
    expect(el.textContent).toContain(TestBed.inject(I18n).t('verify.noMail', { email: 'a@b.c' }));
    expect(el.textContent).not.toContain(E('verify.resend'));
  });
});

describe('SSO_NOTICES', () => {
  it('every code has its sentence', async () => {
    await TestBed.inject(I18n).ready;
    for (const [code, key] of [...Object.entries(SSO_NOTICES), ...Object.entries(GOOGLE_NOTICES)]) expect(TestBed.inject(I18n).t(key), code).not.toBe(key);
  });
  it('falls back to the common sentence, and says nothing for an unknown code', () => {
    expect(ssoNoticeKey('required', 'google')).toBe('auth.sso.required');
    expect(ssoNoticeKey('no_account', 'other')).toBe('auth.sso.no_account');
    expect(ssoNoticeKey('whatever', 'google')).toBe('');
    expect(ssoNoticeKey()).toBe('');
  });
});

describe('guestGuard', () => {
  const go = (user: unknown, redirect?: string) => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Auth, useValue: { ensure: async () => user } }] });
    return TestBed.runInInjectionContext(() => guestGuard({ queryParamMap: convertToParamMap(redirect ? { redirect } : {}) } as never, {} as never));
  };
  it('a signed-in visitor goes where the link was heading, never to another site', async () => {
    expect(String(await go({ id: 'u' }, '/flags?org=1'))).toBe('/flags?org=1');
    TestBed.resetTestingModule();
    expect(String(await go({ id: 'u' }, '//evil.example'))).toBe('/');
  });
  it('a signed-out visitor sees the form', async () => expect(await go(null)).toBe(true));
});

describe('authErrorKey', () => {
  const err = (status: number, error: unknown = null) => new HttpErrorResponse({ status, error });
  it('tells an SSO-enforced login apart from closed sign-ups', () => {
    expect(authErrorKey(err(403, { ssoRequired: true }))).toBe('auth.ssoRequired');
    expect(authErrorKey(err(403))).toBe('auth.closed');
    expect(authErrorKey(err(401))).toBe('auth.invalid');
  });
});
