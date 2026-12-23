// People affected by an error (unified id, period, version), its main pages, the sort by people and what the last visitor saw.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let projectA: string;
let publicKey: string;

before(async () => {
  h = await start();
  A = await signup(h.base, 'impact');
  B = await signup(h.base, 'impactother');
  const created = (await A.client.req('POST', '/api/v1/projects', { name: 'impact' })).json;
  projectA = created.id;
  publicKey = created.publicKey;
  await dropConsent(h, projectA);
});
after(() => h?.close());

const url = (q = '') => `/api/v1/projects/${projectA}/issues${q}`;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const session = () => `ses_${uuid7()}`;

interface E { event: string; who: string; at: number; session?: string; props?: Record<string, unknown> }
const ingest = async (events: E[]) => {
  const r = await new Client(h.base).req('POST', '/i/v1/events', {
    api_key: publicKey, sent_at: '',
    batch: events.map((e) => ({ id: uuid7(), event: e.event, ts: ago(e.at), distinct_id: e.who, ...(e.session ? { session_id: e.session } : {}), props: e.props ?? {} })),
  });
  assert.ok(r.status < 300, r.text);
};
const error = (name: string, who: string, at: number, props: Record<string, unknown> = {}, s?: string): E => ({
  event: '$error', who, at, session: s, props: { type: 'TypeError', message: name, fingerprint: name, url: 'https://shop.example/checkout?card=4242', release: '2.0.0', ...props },
});
const list = async (q = '') => {
  const r = await A.client.req('GET', url(q));
  assert.equal(r.status, 200, r.text);
  return r.json as { items: any[]; nextCursor: string | null };
};
const HOUR = 3_600_000, DAY = 24 * HOUR;

test('an empty project has an empty list, sorted by people too', async () => {
  assert.deepEqual(await list(), { items: [], nextCursor: null });
  assert.deepEqual(await list('?sort=people'), { items: [], nextCursor: null });
});

test('people are counted on the unified id, not by occurrence, with the main pages', async () => {
  const s1 = session();
  await ingest([
    // "noisy": one visitor six times. "wide": three people, one of them under two ids.
    ...Array.from({ length: 6 }, (_, i) => error('noisy', 'one', HOUR + i * 1000, {}, s1)),
    error('wide', 'anon-9', 3 * HOUR), error('wide', 'alice', 2 * HOUR, { url: 'https://shop.example/cart' }),
    error('wide', 'bob', 2 * HOUR), error('wide', 'carol', 2 * HOUR, { url: 'https://shop.example/cart' }), error('wide', 'alice', HOUR, { url: undefined, screen: 'Checkout' }),
    // Seen only long ago, on an older version.
    error('old', 'dan', 20 * DAY, { release: '1.0.0' }),
    { event: '$identify', who: 'alice', at: HOUR, props: { $anon_distinct_id: 'anon-9' } },
  ]);
  await h.owner.query('INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [projectA, A.orgId, 'anon-9', 'alice']);

  const { items } = await list('?sort=people');
  assert.deepEqual([items[0].title.split(': ')[1], items[0].people, Number(items[0].count)], ['wide', 3, 5], 'wide first');
  assert.deepEqual(items.slice(1).map((i) => [i.title.split(': ')[1], i.people]).sort(), [['noisy', 1], ['old', 1]]);
  const wide = items[0];
  assert.deepEqual([wide.pageCount, wide.pages.length], [3, 1]);
  assert.deepEqual(wide.pages[0], { path: '/cart', people: 2, occurrences: 2 }, 'the page that reaches most people, without query');
  assert.ok(!JSON.stringify(items).includes('4242'), 'no query string anywhere in the pages');

  const period = `from=${ago(DAY)}&to=${ago(0)}`;
  assert.deepEqual((await list(`?sort=people&${period}`)).items.map((i) => i.title.split(': ')[1]), ['wide', 'noisy']);
  // Alive during the period but without an occurrence in it: listed, with nobody.
  const mid = await list(`?from=${ago(10 * HOUR)}&to=${ago(150 * 60_000)}`);
  assert.deepEqual(mid.items.map((i) => [i.title.split(': ')[1], i.people]), [['wide', 1]]);
  assert.deepEqual((await list('?version=1.0.0')).items.map((i) => [i.people, i.pageCount]), [[1, 1]]);

  const d = (await A.client.req('GET', `${url(`/${wide.id}`)}?${period}`)).json;
  assert.deepEqual([d.impact.people, d.impact.occurrences, d.impact.pageCount], [3, 5, 3]);
  assert.deepEqual(d.impact.pages.map((p: any) => p.path).sort(), ['/cart', '/checkout', 'Checkout']);
  const narrow = (await A.client.req('GET', `${url(`/${wide.id}`)}?from=${ago(90 * 60_000)}&to=${ago(0)}`)).json;
  assert.equal(narrow.impact.people, 1);
});

test('the sort by people pages through ties without repeat or gap, and refuses another sort\'s cursor', async () => {
  const all = (await list('?sort=people')).items.map((i) => i.id);
  for (const limit of [1, 2]) {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r: { items: { id: string }[]; nextCursor: string | null } = await list(`?sort=people&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...r.items.map((i) => i.id));
      cursor = r.nextCursor;
    } while (cursor && seen.length < 10);
    assert.deepEqual(seen, all, `limit ${limit}`);
  }
  const count = (await list('?sort=count&limit=1')).nextCursor;
  assert.equal((await A.client.req('GET', url(`?sort=people&cursor=${count}`))).status, 400);
});

test('what the last visitor saw: a blocked button, a failed request, and nothing when nothing is known', async () => {
  const s = session(), t = session();
  const sel = 'form > button#pay';
  await ingest([
    { event: '$rageclick', who: 'eve', at: 60_000, session: s, props: { selector: sel, count: 3 } },
    { event: '$deadclick', who: 'eve', at: 59_000, session: s, props: { selector: sel } },
    { event: '$errorclick', who: 'eve', at: 60_000, session: s, props: { selector: sel, fingerprint: 'blocked' } },
    error('blocked', 'eve', 60_000, {}, s),
    { event: '$network', who: 'fred', at: 30_500, session: t, props: { method: 'POST', url: 'https://api.shop.example/pay?key=secret', status: 500 } },
    { event: '$network', who: 'fred', at: 30_400, session: t, props: { method: 'GET', url: '/ok', status: 200 } },
    error('refused', 'fred', 30_000, {}, t),
    error('silent', 'gil', 10_000, {}, session()),
  ]);
  const by = new Map((await list()).items.map((i) => [i.title.split(': ')[1], i]));
  assert.deepEqual(by.get('blocked').seen, { kind: 'blocked', button: true });
  assert.deepEqual(by.get('refused').seen, { kind: 'request', status: 500, path: '/pay', afterClick: false });
  assert.equal(by.get('silent').seen, null);
  assert.equal(by.get('noisy').seen, null);
  const d = (await A.client.req('GET', url(`/${by.get('refused').id}`))).json;
  assert.equal(d.seen.status, 500);
});

test('another organization reads nothing of it', async () => {
  const id = (await list()).items[0].id;
  assert.ok([403, 404].includes((await B.client.req('GET', url('?sort=people'))).status));
  assert.ok([403, 404].includes((await B.client.req('GET', url(`/${id}`))).status));
});
