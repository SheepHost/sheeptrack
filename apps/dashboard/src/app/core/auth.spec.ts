import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Connectivity } from './api';
import { Auth, authGuard } from './auth';
import { I18n } from './i18n';
import { Settings } from './settings';

const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const };

describe('Auth', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'login', children: [] }]), provideHttpClient(), provideHttpClientTesting()] }));

  it('signs out on a new 401', () => {
    const auth = TestBed.inject(Auth), net = TestBed.inject(Connectivity);
    auth.setMe(me); TestBed.tick();
    net.unauthorized.update((n) => n + 1); TestBed.tick();
    expect(auth.user()).toBeNull();
  });

  it('a 401 mid-use goes to the login form with the page to come back to and the expiry flag', async () => {
    const auth = TestBed.inject(Auth), net = TestBed.inject(Connectivity), router = TestBed.inject(Router);
    await router.navigateByUrl('/login'); // any known route: the router url is what is kept
    const spy = vi.spyOn(router, 'navigate');
    Object.defineProperty(router, 'url', { get: () => '/flags?project=p1&range=7d' });
    auth.setMe(me); TestBed.tick();
    net.unauthorized.update((n) => n + 1); TestBed.tick();
    expect(spy).toHaveBeenCalledWith(['/login'], { queryParams: { redirect: '/flags?project=p1&range=7d', expired: 1 } });
  });

  it('a 401 drops the cached session so the guard does not reopen the shell', async () => {
    const auth = TestBed.inject(Auth), net = TestBed.inject(Connectivity);
    auth.setMe(me); TestBed.tick();
    net.unauthorized.update((n) => n + 1); TestBed.tick();
    expect(await auth.ensure()).toBeNull();
  });

  it('a stale 401 counter does not sign out a user who just logged in again', () => {
    const auth = TestBed.inject(Auth), net = TestBed.inject(Connectivity);
    TestBed.tick();
    net.unauthorized.update((n) => n + 1); TestBed.tick(); // 401 while signed out (e.g. the org switch fired after logout)
    auth.setMe(me); TestBed.tick();
    expect(auth.user()).toEqual(me.user);
  });

  it('a 503 on GET /me is not cached as "signed out": the next ensure() asks the server again', async () => {
    const auth = TestBed.inject(Auth), http = TestBed.inject(HttpTestingController);
    const first = auth.ensure();
    http.expectOne((r) => r.url.endsWith('/me')).flush('down', { status: 503, statusText: 'Service Unavailable' });
    expect(await first).toBeNull();
    const second = auth.ensure();
    http.expectOne((r) => r.url.endsWith('/me')).flush(me);
    expect(await second).toEqual(me.user);
  });

  it('a 401 on GET /me is cached as signed out', async () => {
    const auth = TestBed.inject(Auth), http = TestBed.inject(HttpTestingController);
    const first = auth.ensure();
    http.expectOne((r) => r.url.endsWith('/me')).flush('no', { status: 401, statusText: 'Unauthorized' });
    expect(await first).toBeNull();
    expect(await auth.ensure()).toBeNull();
    http.expectNone((r) => r.url.endsWith('/me'));
  });
});

describe('Auth keeps the language on the account', () => {
  const locale = (http: HttpTestingController) => http.match((r) => r.url.endsWith('/me/locale') && r.method === 'PUT');
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] }));
  /** The language in use changes once its dictionary has loaded, so wait for it before looking at what was sent. */
  async function switchTo(lang: 'fr' | 'en') {
    TestBed.inject(Settings).set({ lang });
    await vi.waitFor(() => { TestBed.tick(); expect(TestBed.inject(I18n).lang()).toBe(lang); });
  }
  /** Sets the language before anything reads it, as when the page opens in that language. */
  function start(lang: 'fr' | 'en') {
    TestBed.inject(Settings).set({ lang });
    return { auth: TestBed.inject(Auth), http: TestBed.inject(HttpTestingController) };
  }

  it('sends the language once when the account has none, and again only when it changes', async () => {
    const { auth, http } = start('fr');
    auth.setMe(me); TestBed.tick();
    let calls = locale(http);
    expect(calls.map((c) => c.request.body)).toEqual([{ locale: 'fr' }]);
    calls[0].flush({ locale: 'fr' }); TestBed.tick();
    expect(locale(http)).toHaveLength(0); // nothing new: the account now holds fr
    await switchTo('en');
    calls = locale(http);
    expect(calls.map((c) => c.request.body)).toEqual([{ locale: 'en' }]);
    calls[0].flush({ locale: 'en' }); TestBed.tick();
    await switchTo('fr'); // back to the first one is a change too
    expect(locale(http).map((c) => c.request.body)).toEqual([{ locale: 'fr' }]);
  });

  it('does nothing when the account already holds the language, or when nobody is signed in', () => {
    const { auth, http } = start('en');
    TestBed.tick();
    expect(locale(http)).toHaveLength(0);
    auth.setMe({ ...me, user: { ...me.user, locale: 'en' } }); TestBed.tick();
    expect(locale(http)).toHaveLength(0);
  });

  it('does not ask again after a refusal (support session, older server) until the language changes', () => {
    const { auth, http } = start('fr');
    auth.setMe(me); TestBed.tick();
    locale(http)[0].flush('no', { status: 403, statusText: 'Forbidden' }); TestBed.tick();
    expect(locale(http)).toHaveLength(0);
    expect(auth.user()?.locale).toBeUndefined();
  });
});

describe('authGuard when the server cannot be reached', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'login', children: [] }, { path: 'unavailable', children: [] }]), provideHttpClient(), provideHttpClientTesting()] }));
  const run = async (status: number) => {
    const http = TestBed.inject(HttpTestingController);
    const result = TestBed.runInInjectionContext(() => authGuard({} as never, { url: '/flags?x=1' } as never)) as Promise<unknown>;
    await Promise.resolve();
    const req = http.expectOne((r) => r.url.endsWith('/me'));
    status === 0 ? req.error(new ProgressEvent('error'), { status: 0 }) : req.flush('x', { status, statusText: 'x' });
    return String(await result);
  };

  it.each([500, 502, 503, 0])('a %s on /me goes to the retry screen, not to the login form', async (status) => {
    const url = await run(status);
    expect(url).toContain('/unavailable');
    expect(url).toContain('redirect=%2Fflags%3Fx%3D1');
    expect(TestBed.inject(Auth).unavailable()).toBe(true);
  });

  it('a 401 on /me goes to the login form', async () => {
    expect(await run(401)).toContain('/login');
    expect(TestBed.inject(Auth).unavailable()).toBe(false);
  });

  it('a later good answer clears the unavailable state and lets the guard through', async () => {
    await run(503);
    const auth = TestBed.inject(Auth), http = TestBed.inject(HttpTestingController);
    const again = auth.ensure();
    http.expectOne((r) => r.url.endsWith('/me')).flush(me);
    expect(await again).toEqual(me.user);
    expect(auth.unavailable()).toBe(false);
  });
});
