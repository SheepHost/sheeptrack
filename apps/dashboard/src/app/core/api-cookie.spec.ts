import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { apiInterceptor } from './api';
import { fakeCookie } from './testing-cookie';

describe('CSRF cookie reading (apiInterceptor)', () => {
  let jar: ReturnType<typeof fakeCookie>;
  beforeEach(() => { jar = fakeCookie(); TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([apiInterceptor])), provideHttpClientTesting()] }); });
  afterEach(() => jar.restore());

  function post() {
    TestBed.inject(HttpClient).post('/api/v1/x', {}).subscribe();
    const r = TestBed.inject(HttpTestingController).expectOne('/api/v1/x');
    r.flush({});
    return r.request.headers.get('X-CSRF-Token');
  }

  it('sends the decoded cookie value', () => {
    jar.set('st_csrf', 'a%20b%2Bc');
    expect(post()).toBe('a b+c');
  });

  it.each(['%', '%E0%A4%A', 'abc%zz'])('a malformed escape (%s) neither throws nor sends a header', (raw) => {
    jar.set('st_csrf', raw);
    expect(post()).toBeNull();
  });

  it('no cookie: no header', () => expect(post()).toBeNull());
});
