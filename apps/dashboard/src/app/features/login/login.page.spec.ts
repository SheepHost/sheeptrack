import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { LoginPage, authErrorKey } from './login.page';

const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const };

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
    expect(c.error()).toBe('');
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

describe('LoginPage after an SSO sign-in refused for lack of a seat', () => {
  async function setup(sso?: string) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(LoginPage);
    if (sso) f.componentRef.setInput('sso', sso);
    f.detectChanges();
    http.expectOne('/api/v1/auth/config').flush({ signupAllowed: true, oidcEnabled: false, tenancyMode: 'multi' });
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

describe('authErrorKey', () => {
  const err = (status: number, error: unknown = null) => new HttpErrorResponse({ status, error });
  it('tells an SSO-enforced login apart from closed sign-ups', () => {
    expect(authErrorKey(err(403, { ssoRequired: true }))).toBe('auth.ssoRequired');
    expect(authErrorKey(err(403))).toBe('auth.closed');
    expect(authErrorKey(err(401))).toBe('auth.invalid');
  });
});
