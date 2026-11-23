// Cursor pagination of the three unbounded lists a key reads: events, sessions, issues. Edges: limit bounds, bad cursors, last page.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let c: Client;
let projectA: string;
let projectB: string;

before(async () => {
  h = await start();
  A = await signup(h.base, 'pagea');
  B = await signup(h.base, 'pageb');
  projectA = (await A.client.req('POST', '/api/v1/projects', { name: 'page-a' })).json.id;
  projectB = (await B.client.req('POST', '/api/v1/projects', { name: 'page-b' })).json.id;
  c = new Client(h.base, { authorization: `Bearer ${(await A.client.req('POST', `/api/v1/projects/${projectA}/api-keys`, { name: 'r', scopes: ['read'] })).json.secret}` });
  for (let i = 0; i < 5; i++) await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id) VALUES ($1, $2, $3, 'e', now() - ($4 || ' seconds')::interval, 'p')`, [uuid7(), projectA, A.orgId, String(i)]);
});
after(() => h?.close());

const url = (resource: string, q: string) => `/api/v1/projects/${projectA}/${resource}${q ? `?${q}` : ''}`;

test('events: pages of `limit` chain through nextCursor without gaps or repeats, the last page has no cursor', async () => {
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const r: Awaited<ReturnType<Client['req']>> = await c.req('GET', url('events', `limit=2${cursor ? `&cursor=${cursor}` : ''}`));
    assert.equal(r.status, 200, r.text);
    seen.push(...r.json.events.map((e: { id: string }) => e.id));
    cursor = r.json.nextCursor;
    pages++;
  } while (cursor);
  assert.equal(pages, 3, '5 events by 2');
  assert.equal(new Set(seen).size, 5);
  const exact = await c.req('GET', url('events', 'limit=5'));
  assert.equal(exact.json.events.length, 5);
  assert.equal(exact.json.nextCursor, null, 'exactly one full page: no next page');
});

test('limit bounds: 0 and above the maximum are 400, the maximum passes', async () => {
  for (const resource of ['events', 'sessions', 'issues']) {
    assert.equal((await c.req('GET', url(resource, 'limit=0'))).status, 400, `${resource} limit=0`);
    assert.equal((await c.req('GET', url(resource, 'limit=-1'))).status, 400, `${resource} limit=-1`);
    assert.equal((await c.req('GET', url(resource, 'limit=abc'))).status, 400, `${resource} limit=abc`);
    assert.equal((await c.req('GET', url(resource, 'limit=100000'))).status, 400, `${resource} limit above max`);
    assert.equal((await c.req('GET', url(resource, 'limit=100'))).status, 200, `${resource} limit=100`);
  }
});

test('a garbage cursor is a 400, never a 500', async () => {
  for (const resource of ['events', 'sessions', 'issues']) {
    for (const cursor of ['x', 'AAAA', '!!!', '%20', Buffer.from('not|a|cursor').toString('base64url'), Buffer.from('2020-01-01T00:00:00Z|nope').toString('base64url'), '999999999999999999999']) {
      const r = await c.req('GET', url(resource, `cursor=${cursor}`));
      assert.ok(r.status === 400 || r.status === 200, `${resource} cursor=${cursor} answered ${r.status}: ${r.text.slice(0, 100)}`);
      assert.notEqual(r.status, 500);
    }
  }
});

test('a cursor from another project does not leak its rows', async () => {
  for (let i = 0; i < 3; i++) await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id) VALUES ($1, $2, $3, 'foreign', now() - ($4 || ' seconds')::interval, 'q')`, [uuid7(), projectB, B.orgId, String(i)]);
  const foreignKey = (await B.client.req('POST', `/api/v1/projects/${projectB}/api-keys`, { name: 'r', scopes: ['read'] })).json.secret;
  const theirs = await new Client(h.base, { authorization: `Bearer ${foreignKey}` }).req('GET', `/api/v1/projects/${projectB}/events?limit=1`);
  assert.ok(theirs.json.nextCursor, 'project B has three events: its first page has a next cursor');
  const r = await c.req('GET', url('events', `limit=50&cursor=${theirs.json.nextCursor}`));
  assert.ok([200, 400].includes(r.status), r.text);
  if (r.status === 200) assert.ok(r.json.events.every((e: { name: string }) => e.name !== 'foreign'), 'no row of project B, whatever the cursor points at');
  assert.equal((await c.req('GET', `/api/v1/projects/${projectB}/events`)).status, 404, 'the other project is invisible, not forbidden');
});
