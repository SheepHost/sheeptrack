import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Connectivity, apiInterceptor } from './api';
import { fakeCookie } from './testing-cookie';

describe('apiInterceptor', () => {
  let http: HttpClient, ctl: HttpTestingController, net: Connectivity, jar: ReturnType<typeof fakeCookie>;
  beforeEach(() => {
    jar = fakeCookie(); jar.set('st_csrf', 'tok%3D1');
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([apiInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpClient); ctl = TestBed.inject(HttpTestingController); net = TestBed.inject(Connectivity);
  });
  afterEach(() => { ctl.verify(); jar.restore(); });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s carries the CSRF token (decoded) and the credentials', (method) => {
    http.request(method, '/api/v1/projects/p1').subscribe();
    const r = ctl.expectOne('/api/v1/projects/p1');
    expect(r.request.headers.get('X-CSRF-Token')).toBe('tok=1');
    expect(r.request.withCredentials).toBe(true);
    r.flush({});
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('%s carries the credentials but no CSRF token', (method) => {
    http.request(method, '/api/v1/projects').subscribe();
    const r = ctl.expectOne('/api/v1/projects');
    expect(r.request.headers.has('X-CSRF-Token')).toBe(false);
    expect(r.request.withCredentials).toBe(true);
    r.flush({});
  });

  it('only talks to /api/v1: other URLs, even ones that start the same way, are left alone', () => {
    for (const url of ['/api/v10/x', '/api/v1evil/x', 'https://other.example/api/v1/x', '/healthz']) {
      http.post(url, {}).subscribe();
      const r = ctl.expectOne(url);
      expect(r.request.headers.has('X-CSRF-Token'), url).toBe(false);
      expect(r.request.withCredentials, url).toBe(false);
      r.flush({});
    }
    http.get('/api/v1?x=1').subscribe();
    expect(ctl.expectOne('/api/v1?x=1').request.withCredentials).toBe(true);
  });

  it('a 401 on an API call counts as an expired session, a 401 under /auth (wrong password or TOTP code) does not', () => {
    const before = net.unauthorized();
    http.get('/api/v1/projects/p1/flags').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/projects/p1/flags').flush('no', { status: 401, statusText: 'Unauthorized' });
    expect(net.unauthorized()).toBe(before + 1);
    for (const url of ['/api/v1/auth/login', '/api/v1/auth/totp/verify']) {
      http.post(url, {}).subscribe({ error: () => undefined });
      ctl.expectOne(url).flush('bad code', { status: 401, statusText: 'Unauthorized' });
    }
    expect(net.unauthorized()).toBe(before + 1);
  });

  it('any answer means the connection is back, an error one too', () => {
    http.get('/api/v1/me').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/me').error(new ProgressEvent('error'));
    expect(net.offline()).toBe(true);
    http.get('/api/v1/me').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/me').flush('x', { status: 401, statusText: 'Unauthorized' });
    expect(net.offline()).toBe(false);
  });

  it('other errors do not sign out; status 0 marks the app offline and the next answer brings it back', () => {
    const before = net.unauthorized();
    http.get('/api/v1/me').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/me').flush('x', { status: 500, statusText: 'Server Error' });
    http.get('/api/v1/me').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/me').flush('x', { status: 403, statusText: 'Forbidden' });
    expect(net.unauthorized()).toBe(before);
    expect(net.offline()).toBe(false);
    http.get('/api/v1/me').subscribe({ error: () => undefined });
    ctl.expectOne('/api/v1/me').error(new ProgressEvent('error'), { status: 0 });
    expect(net.offline()).toBe(true);
    http.get('/api/v1/me').subscribe();
    ctl.expectOne('/api/v1/me').flush({});
    expect(net.offline()).toBe(false);
  });
});
