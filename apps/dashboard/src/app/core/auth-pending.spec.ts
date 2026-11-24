import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Auth } from './auth';

const me = { user: { id: 'u', email: 'a@b.c' }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const };
const other = { ...me, user: { id: 'v', email: 'x@y.z' } };

describe('Auth.ensure while /me is slow', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] }));
  const req = () => TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/me'));

  it.each([[0, 'Unknown Error'], [504, 'Gateway Timeout'], [503, 'Unavailable']])('status %i is not cached as signed out: the next ensure() asks again', async (status, statusText) => {
    const auth = TestBed.inject(Auth);
    const first = auth.ensure();
    req().flush('x', { status, statusText });
    expect(await first).toBeNull();
    expect(auth.user()).toBeUndefined(); // still unresolved, not "signed out"
    const second = auth.ensure();
    req().flush(me);
    expect(await second).toEqual(me.user);
  });

  it.each([[0, 'Unknown Error'], [504, 'Gateway Timeout']])('status %i then setMe() during the wait: the cached session survives and waiters get it', async (status, statusText) => {
    const auth = TestBed.inject(Auth);
    const waiting = auth.ensure();
    const r = req();
    auth.setMe(me); // e.g. the user just logged in while /me dragged on
    r.flush('x', { status, statusText });
    expect(await waiting).toEqual(me.user);
    expect(await auth.ensure()).toEqual(me.user); // cache intact, no new request
    TestBed.inject(HttpTestingController).expectNone((q) => q.url.endsWith('/me'));
    expect(auth.user()).toEqual(me.user);
  });

  it('a late /me success does not overwrite a session set meanwhile', async () => {
    const auth = TestBed.inject(Auth);
    const waiting = auth.ensure();
    const r = req();
    auth.setMe(other);
    r.flush(me);
    expect(await waiting).toEqual(other.user);
    expect(auth.user()).toEqual(other.user);
  });

  it('a late 401 does not sign out a session set meanwhile', async () => {
    const auth = TestBed.inject(Auth);
    const waiting = auth.ensure();
    const r = req();
    auth.setMe(me);
    r.flush('no', { status: 401, statusText: 'Unauthorized' });
    expect(await waiting).toEqual(me.user);
    expect(auth.user()).toEqual(me.user);
  });

  it('concurrent ensure() calls share one request', async () => {
    const auth = TestBed.inject(Auth);
    const a = auth.ensure(), b = auth.ensure();
    req().flush(me);
    expect(await a).toEqual(me.user); expect(await b).toEqual(me.user);
  });
});
