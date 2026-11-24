import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { apiInterceptor } from './api';

describe('CSRF cookie reading (apiInterceptor)', () => {
  const clear = () => { document.cookie = 'st_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/'; };
  beforeEach(() => { clear(); TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([apiInterceptor])), provideHttpClientTesting()] }); });
  afterEach(clear);

  function post() {
    TestBed.inject(HttpClient).post('/api/v1/x', {}).subscribe();
    const r = TestBed.inject(HttpTestingController).expectOne('/api/v1/x');
    r.flush({});
    return r.request.headers.get('X-CSRF-Token');
  }

  it('sends the decoded cookie value', () => {
    document.cookie = 'st_csrf=a%20b%2Bc; path=/';
    expect(post()).toBe('a b+c');
  });

  it.each(['%', '%E0%A4%A', 'abc%zz'])('a malformed escape (%s) neither throws nor sends a header', (raw) => {
    document.cookie = `st_csrf=${raw}; path=/`;
    expect(post()).toBeNull();
  });

  it('no cookie: no header', () => expect(post()).toBeNull());
});
