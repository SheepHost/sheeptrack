import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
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
});
