import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AnalyticsApi } from './api-analytics';
import { ObserveApi } from './api-observe';
import { apiInterceptor } from './api';

describe('AnalyticsApi.eventNames', () => {
  let api: AnalyticsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([apiInterceptor])), provideHttpClientTesting()] });
    api = TestBed.inject(AnalyticsApi); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('caches a good answer for the project (one request for two calls)', async () => {
    const first = api.eventNames('p1'), second = api.eventNames('p1');
    http.expectOne('/api/v1/projects/p1/events/names').flush([{ name: 'signup', count: 3 }, 'login', { nope: 1 }, null]);
    expect(await first).toEqual(['signup', 'login']);
    expect(await second).toEqual(['signup', 'login']);
    expect(await api.eventNames('p1')).toEqual(['signup', 'login']); // still no second request (verify() checks)
  });

  it('does not cache a failure: the next call asks again and gets the names', async () => {
    const failed = api.eventNames('p1');
    http.expectOne('/api/v1/projects/p1/events/names').flush('boom', { status: 500, statusText: 'Server Error' });
    expect(await failed).toEqual([]);
    const retry = api.eventNames('p1');
    http.expectOne('/api/v1/projects/p1/events/names').flush([{ name: 'signup', count: 1 }]);
    expect(await retry).toEqual(['signup']);
  });

  it('goes through the interceptor (credentials, so an expired session is noticed)', async () => {
    const r = api.eventNames('p1');
    const req = http.expectOne('/api/v1/projects/p1/events/names');
    expect(req.request.withCredentials).toBe(true);
    req.flush([]);
    await r;
  });

  it('an id the API refuses (`..`) is a rejected call, not an exception thrown at the call site', async () => {
    const observe = TestBed.inject(ObserveApi);
    let thrown: unknown = null;
    let p: Promise<unknown> | undefined;
    try { p = observe.session('p1', '..'); } catch (e) { thrown = e; }
    expect(thrown).toBeNull();
    await expect(p).rejects.toThrow('Invalid API path');
    await expect(observe.deleteSession('p1', '.')).rejects.toThrow('Invalid API path');
    await expect(observe.setIssueStatus('..', 'x', 'open')).rejects.toThrow('Invalid API path');
  });
});
