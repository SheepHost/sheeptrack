import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Connectivity } from './api';
import { Auth } from './auth';

const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const };

describe('Auth', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'login', children: [] }]), provideHttpClient(), provideHttpClientTesting()] }));

  it('signs out on a new 401', () => {
    const auth = TestBed.inject(Auth), net = TestBed.inject(Connectivity);
    auth.setMe(me); TestBed.tick();
    net.unauthorized.update((n) => n + 1); TestBed.tick();
    expect(auth.user()).toBeNull();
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
