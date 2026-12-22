// Keyset pagination of the issue list (sort value + id): ties, an issue that moves between two pages, cursors that are not ours.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let c: Client;
let projectA: string;
let publicKeyA: string;

before(async () => {
  h = await start();
  A = await signup(h.base, 'issuepage');
  const created = (await A.client.req('POST', '/api/v1/projects', { name: 'issue-page' })).json;
  projectA = created.id;
  publicKeyA = created.publicKey;
  c = new Client(h.base, { authorization: `Bearer ${(await A.client.req('POST', `/api/v1/projects/${projectA}/api-keys`, { name: 'r', scopes: ['read'] })).json.secret}` });
  // Six issues: pairs share the same last_seen to the millisecond (ties broken by id), counts are tied the same way.
  for (let i = 0; i < 6; i++) {
    await h.owner.query(
      `INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen, count) VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz, $6)`,
      [projectA, A.orgId, `fp-${i}`, `issue ${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, 0, 100) - Math.floor(i / 2) * 60_000).toISOString(), Math.floor(i / 2) + 1],
    );
  }
});
after(() => h?.close());

const url = (q: string) => `/api/v1/projects/${projectA}/issues?${q}`;
type Item = { id: string; title: string };

async function walk(sort: string, limit: number, between?: (page: number) => Promise<void>) {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const r: Awaited<ReturnType<Client['req']>> = await c.req('GET', url(`sort=${sort}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
    assert.equal(r.status, 200, r.text);
    ids.push(...(r.json.items as Item[]).map((i) => i.id));
    cursor = r.json.nextCursor;
    if (!cursor) return ids;
    await between?.(page);
  }
  assert.fail('the cursor chain does not end');
}

test('every sort: pages of any size chain without repeat or gap, ties included', async () => {
  for (const sort of ['lastSeen', 'firstSeen', 'count']) {
    const all = await walk(sort, 6);
    assert.equal(all.length, 6);
    for (const limit of [1, 2, 4, 5]) assert.deepEqual(await walk(sort, limit), all, `${sort} limit ${limit}`);
  }
});

test('the cursor is opaque, not an issue id', async () => {
  const r = await c.req('GET', url('limit=2'));
  assert.ok(r.json.nextCursor && !/^[0-9a-f]{8}-/.test(r.json.nextCursor));
});

test('an issue that gets a new occurrence between two pages is not repeated and does not hide the others', async () => {
  const seen = new Set<string>();
  const ids = await walk('lastSeen', 2, async (page) => {
    // An unseen issue jumps to the top. Whole milliseconds, like every writer of the app (the keyset cursor carries milliseconds): `now()` has microseconds.
    if (page === 0) await h.owner.query(`UPDATE issues SET last_seen = date_trunc('milliseconds', now()) WHERE project_id = $1 AND fingerprint = 'fp-4'`, [projectA]);
  });
  for (const id of ids) { assert.ok(!seen.has(id), `repeated ${id}`); seen.add(id); }
  // Page 0 is always fp-0 and fp-1 (the two most recent). fp-4, not seen yet, then jumps above the cursor: it is not shown, the three others (fp-2, fp-3, fp-5) are.
  assert.equal(ids.length, 5, `${ids.length} issues`);
});

test('a cursor that is not ours, or from another sort, is a 400', async () => {
  const good = (await c.req('GET', url('sort=count&limit=2'))).json.nextCursor as string;
  assert.ok(good);
  for (const cursor of ['x', '00000000-0000-4000-8000-000000000001', Buffer.from('["lastSeen","nope","x"]').toString('base64url'), `${good}A`]) {
    assert.equal((await c.req('GET', url(`sort=count&cursor=${encodeURIComponent(cursor)}`))).status, 400, cursor);
  }
  assert.equal((await c.req('GET', url(`sort=lastSeen&cursor=${encodeURIComponent(good)}`))).status, 400, 'a count cursor on a lastSeen list');
  assert.equal((await c.req('GET', url(`sort=count&cursor=${encodeURIComponent(good)}`))).status, 200);
});

test('issue timestamps stay whole milliseconds: the keyset cursor carries milliseconds, a finer value would be skipped', async () => {
  // The only writer is the ingestion (JS dates). If it ever stored `now()` or a finer instant, rows between `.123000` and `.123456` would
  // fall between two pages (see issues.cursor.ts): this test fails first.
  const r = await new Client(h.base).req('POST', '/i/v1/events', {
    api_key: publicKeyA, sent_at: '',
    batch: [{ id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'u1', session_id: `ses_${uuid7()}`, props: { type: 'TypeError', message: 'whole ms', stack: 'TypeError: whole ms\n    at f (https://h/a.js:1:1)' } }],
  });
  assert.ok(r.status < 300, r.text);
  const { rows } = await h.owner.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE last_seen <> date_trunc('milliseconds', last_seen) OR first_seen <> date_trunc('milliseconds', first_seen))::int AS finer FROM issues WHERE project_id = $1`, [projectA]);
  assert.ok(rows[0].total >= 7, 'the ingested issue is there next to the six fixtures');
  assert.equal(rows[0].finer, 0, 'no first_seen / last_seen finer than a millisecond');
});

test('a past period lists the issues seen before, during and after it, not those that ended before or began after', async () => {
  const add = (fp: string, first: string, last: string) => h.owner.query(
    `INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen, count) VALUES ($1, $2, $3, $3, $4, $5, 2)`, [projectA, A.orgId, fp, first, last]);
  await add('still-going', '2025-03-01T00:00:00Z', '2025-06-01T00:00:00Z');
  await add('inside', '2025-04-02T00:00:00Z', '2025-04-03T00:00:00Z');
  await add('ended-before', '2025-03-01T00:00:00Z', '2025-03-02T00:00:00Z');
  await add('began-after', '2025-05-01T00:00:00Z', '2025-05-02T00:00:00Z');
  const r = await c.req('GET', url('from=2025-04-01T00:00:00Z&to=2025-04-08T00:00:00Z'));
  assert.deepEqual((r.json.items as Item[]).map((i) => i.title), ['still-going', 'inside']);
});
