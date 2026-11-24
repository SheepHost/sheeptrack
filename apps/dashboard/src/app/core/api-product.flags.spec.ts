import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FLAG_PAGES, FlagRow, FlagsApi } from './api-product';

const row = (key: string) => ({ id: `id-${key}`, key }) as unknown as FlagRow;

describe('FlagsApi.listAll', () => {
  let api: FlagsApi, http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(FlagsApi); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  const next = (cursor: string | null, body: FlagRow[], expectCursor: string | null) => {
    const req = http.expectOne((r) => r.url.endsWith('/flags') && r.params.get('cursor') === expectCursor);
    req.flush(body, { headers: cursor ? { 'X-Next-Cursor': cursor } : {} });
  };
  const tick = () => new Promise((r) => setTimeout(r));

  it('a single page has no cursor: one request, nothing truncated', async () => {
    const done = api.listAll('p1', {});
    next(null, [row('a'), row('b')], null);
    expect(await done).toEqual({ rows: [row('a'), row('b')], truncated: false });
  });

  it('an empty project: no rows, nothing truncated', async () => {
    const done = api.listAll('p1', {});
    next(null, [], null);
    expect(await done).toEqual({ rows: [], truncated: false });
  });

  it('chains the pages through X-Next-Cursor and keeps the order', async () => {
    const done = api.listAll('p1', { environment: 'dev' });
    next('c1', [row('a')], null);
    await tick();
    next('c2', [row('b')], 'c1');
    await tick();
    next(null, [row('c')], 'c2');
    const r = await done;
    expect(r.rows.map((x) => x.key)).toEqual(['a', 'b', 'c']);
    expect(r.truncated).toBe(false);
  });

  it('keeps the filters on every page', async () => {
    const done = api.listAll('p1', { environment: 'prod', q: 'beta' });
    http.expectOne((r) => r.params.get('environment') === 'prod' && r.params.get('q') === 'beta' && !r.params.has('cursor')).flush([], { headers: { 'X-Next-Cursor': 'c1' } });
    await tick();
    http.expectOne((r) => r.params.get('environment') === 'prod' && r.params.get('q') === 'beta' && r.params.get('cursor') === 'c1').flush([]);
    await done;
  });

  it('gives up after FLAG_PAGES pages and says the list is truncated', async () => {
    const done = api.listAll('p1', {});
    let cursor: string | null = null;
    for (let i = 0; i < FLAG_PAGES; i++) { next(`c${i}`, [row(`f${i}`)], cursor); cursor = `c${i}`; await tick(); }
    const r = await done;
    expect(r.truncated).toBe(true);
    expect(r.rows.length).toBe(FLAG_PAGES);
  });

  it('a failing page fails the whole call (no half list shown as complete)', async () => {
    const done = api.listAll('p1', {});
    next('c1', [row('a')], null);
    await tick();
    http.expectOne((r) => r.params.get('cursor') === 'c1').flush('boom', { status: 500, statusText: 'Server Error' });
    await expect(done).rejects.toBeTruthy();
  });
});
