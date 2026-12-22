// Replay workflow against the real stack: frustration score at ingestion, seen state, comments, playlists, rights and RLS.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let V: Awaited<ReturnType<typeof signup>>; // viewer of A
let B: Awaited<ReturnType<typeof signup>>; // other organization
let project: { id: string; publicKey: string };
const calm = `ses_calm_${randomUUID()}`;
const angry = `ses_angry_${randomUUID()}`;
const sdk = () => new Client(h.base, { origin: 'https://shop.example.com' });
const base = () => `/api/v1/projects/${project.id}`;

async function ingest(sid: string, names: string[], at = Date.now()) {
  const batch = names.map((event, i) => ({ id: uuid7(), event, ts: new Date(at + i * 100).toISOString(), distinct_id: 'u1', session_id: sid, props: event === '$error' ? { message: 'boom' } : { url: '/cart' } }));
  const r = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: new Date().toISOString(), batch });
  assert.equal(r.status, 202, r.text);
}

before(async () => {
  h = await start();
  A = await signup(h.base, 'rpw');
  V = await signup(h.base, 'rpw-viewer');
  B = await signup(h.base, 'rpw-other');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'rpw', allowedOrigins: ['https://shop.example.com'] })).json;
  await ingest(calm, ['$pageview', '$deadclick']);
  // Two batches: the counters add up on the session upsert.
  await ingest(angry, ['$pageview', '$rageclick', '$error'], Date.now() - 5000);
  await ingest(angry, ['$errorclick', '$deadclick', '$rageclick']);
});
after(() => h?.close());

test('frustration counters and score are maintained at ingestion', async () => {
  const rows = (await h.owner.query('SELECT id, rage_clicks, dead_clicks, error_clicks, error_count, frustration_score FROM sessions WHERE project_id = $1', [project.id])).rows;
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual({ ...by[calm], id: undefined }, { id: undefined, rage_clicks: 0, dead_clicks: 1, error_clicks: 0, error_count: 0, frustration_score: 1 });
  assert.deepEqual({ ...by[angry], id: undefined }, { id: undefined, rage_clicks: 2, dead_clicks: 1, error_clicks: 1, error_count: 1, frustration_score: 3 * 2 + 1 + 4 + 2 });
});

test('list: frustration sort and filter, score in the rows, cursor pagination on the score', async () => {
  const sorted = await A.client.req('GET', `${base()}/sessions?sort=frustrationScore`);
  assert.equal(sorted.status, 200, sorted.text);
  assert.deepEqual(sorted.json.items.map((s: { id: string }) => s.id), [angry, calm]);
  assert.equal(sorted.json.items[0].frustrationScore, 13);
  assert.equal(sorted.json.items[0].rageClicks, 2);
  const page1 = await A.client.req('GET', `${base()}/sessions?sort=frustrationScore&limit=1`);
  const page2 = await A.client.req('GET', `${base()}/sessions?sort=frustrationScore&limit=1&cursor=${page1.json.nextCursor}`);
  assert.deepEqual([page1.json.items[0].id, page2.json.items[0].id], [angry, calm]);
  assert.deepEqual((await A.client.req('GET', `${base()}/sessions?frustrated=true`)).json.items.map((s: { id: string }) => s.id), [angry]);
  assert.deepEqual((await A.client.req('GET', `${base()}/sessions?frustrated=false`)).json.items.map((s: { id: string }) => s.id), [calm]);
});

test('seen state: per user, automatic on open, unviewed filter; viewers can mark, API keys cannot filter', async () => {
  const unseen = async (c: Client) => (await c.req('GET', `${base()}/sessions?viewed=false`)).json.items.map((s: { id: string }) => s.id).sort();
  assert.deepEqual(await unseen(A.client), [angry, calm].sort());
  assert.equal((await A.client.req('POST', `${base()}/sessions/${angry}/view`)).status, 204);
  assert.equal((await A.client.req('POST', `${base()}/sessions/${angry}/view`)).status, 204); // idempotent
  assert.deepEqual(await unseen(A.client), [calm]);
  const list = (await A.client.req('GET', `${base()}/sessions`)).json.items;
  assert.equal(list.find((s: { id: string }) => s.id === angry).viewed, true);
  // Another user has their own state; a viewer may record it.
  assert.deepEqual(await unseen(V.client), [angry, calm].sort());
  assert.equal((await V.client.req('POST', `${base()}/sessions/${calm}/view`)).status, 204);
  assert.deepEqual(await unseen(V.client), [angry]);
  assert.equal((await A.client.req('POST', `${base()}/sessions/nope/view`)).status, 404);
  assert.equal((await B.client.req('POST', `${base()}/sessions/${calm}/view`)).status, 404);
  // API key: no user, so no viewed flag and the filter is refused.
  const key = (await A.client.req('POST', `${base()}/api-keys`, { name: 'k', scopes: ['read'] })).json;
  const kc = new Client(h.base, { authorization: `Bearer ${key.secret}` });
  const kl = await kc.req('GET', `${base()}/sessions`);
  assert.equal(kl.status, 200, kl.text);
  assert.equal(kl.json.items[0].viewed, undefined);
  assert.equal((await kc.req('GET', `${base()}/sessions?viewed=false`)).status, 400);
});

test('comments: add at an offset, ordered, author shown; viewers read only; author or admin deletes', async () => {
  const add = (c: Client, offsetMs: number, text: string) => c.req('POST', `${base()}/sessions/${angry}/comments`, { offsetMs, text });
  const c2 = await add(A.client, 4200, 'The Pay button does not respond');
  assert.equal(c2.status, 201, c2.text);
  assert.equal((await add(A.client, 1000, 'Start of the cart')).status, 201);
  assert.equal((await add(A.client, -1, 'x')).status, 400);
  assert.equal((await add(A.client, 10, '   ')).status, 400);
  assert.equal((await add(V.client, 10, 'viewer')).status, 403);
  const list = await V.client.req('GET', `${base()}/sessions/${angry}/comments`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.map((c: { offsetMs: number }) => c.offsetMs), [1000, 4200]);
  assert.equal(list.json[1].author.id, A.userId);
  assert.equal((await B.client.req('GET', `${base()}/sessions/${angry}/comments`)).status, 404);
  // A member who is not the author cannot delete; the admin (owner) can.
  const M = await signup(h.base, 'rpw-member');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [M.userId, A.orgId]);
  assert.equal((await M.client.req('DELETE', `${base()}/sessions/${angry}/comments/${c2.json.id}`)).status, 403);
  const mine = await M.client.req('POST', `${base()}/sessions/${angry}/comments`, { offsetMs: 0, text: 'mine' });
  assert.equal((await M.client.req('DELETE', `${base()}/sessions/${angry}/comments/${mine.json.id}`)).status, 204);
  assert.equal((await A.client.req('DELETE', `${base()}/sessions/${angry}/comments/${c2.json.id}`)).status, 204);
  assert.equal((await A.client.req('GET', `${base()}/sessions/${angry}/comments`)).json.length, 1);
});

test('playlists: saved filters and collections, membership, list scope, rights', async () => {
  const saved = await A.client.req('POST', `${base()}/session-playlists`, { name: 'Frustrated carts', kind: 'filters', filters: { url: '/cart', frustrated: 'true', cursor: 'drop-me' } });
  assert.equal(saved.status, 201, saved.text);
  assert.deepEqual(saved.json.filters, { url: '/cart', frustrated: 'true' });
  const col = (await A.client.req('POST', `${base()}/session-playlists`, { name: 'To review', kind: 'collection' })).json;
  assert.equal(col.sessionCount, 0);
  assert.equal((await V.client.req('POST', `${base()}/session-playlists`, { name: 'x', kind: 'collection' })).status, 403);
  assert.equal((await A.client.req('POST', `${base()}/session-playlists`, { name: 'x', kind: 'bogus' })).status, 400);

  assert.equal((await A.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: calm })).status, 204);
  assert.equal((await A.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: calm })).status, 204); // idempotent
  assert.equal((await A.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: 'nope' })).status, 404);
  assert.equal((await A.client.req('POST', `${base()}/session-playlists/${saved.json.id}/items`, { sessionId: calm })).status, 400);
  assert.equal((await V.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: angry })).status, 403);

  const scoped = await V.client.req('GET', `${base()}/sessions?playlist=${col.id}`);
  assert.deepEqual(scoped.json.items.map((s: { id: string }) => s.id), [calm]);
  const lists = (await V.client.req('GET', `${base()}/session-playlists?sessionId=${calm}`)).json;
  assert.deepEqual(lists.map((p: { name: string; contains: boolean; sessionCount: number | null }) => [p.name, p.contains, p.sessionCount]), [['To review', true, 1], ['Frustrated carts', false, null]]);

  // Other organization: nothing visible, nothing writable, and RLS hides the rows from the app role.
  assert.equal((await B.client.req('GET', `${base()}/session-playlists`)).status, 404);
  assert.equal((await B.client.req('DELETE', `${base()}/session-playlists/${col.id}`)).status, 404);

  const renamed = await A.client.req('PATCH', `${base()}/session-playlists/${col.id}`, { name: 'Revue jeudi' });
  assert.equal(renamed.json.name, 'Revue jeudi');
  assert.equal((await A.client.req('PATCH', `${base()}/session-playlists/${col.id}`, { filters: { url: 'x' } })).status, 400);
  assert.equal((await A.client.req('DELETE', `${base()}/session-playlists/${col.id}/items/${calm}`)).status, 204);
  assert.equal((await A.client.req('GET', `${base()}/sessions?playlist=${col.id}`)).json.items.length, 0);
  assert.equal((await A.client.req('DELETE', `${base()}/session-playlists/${col.id}`)).status, 204);
  assert.equal((await A.client.req('DELETE', `${base()}/session-playlists/${col.id}`)).status, 404);
});

test('share links never expose the seen state nor collections', async () => {
  const col = (await A.client.req('POST', `${base()}/session-playlists`, { name: 'private', kind: 'collection' })).json;
  await A.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: calm });
  const link = await A.client.req('POST', `${base()}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const anon = new Client(h.base);
  const r = await anon.req('GET', `/api/v1/share/${link.json.token}/sessions?playlist=${col.id}&viewed=false`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.items.length, 2, 'scope ignored for link holders');
  assert.ok(r.json.items.every((s: { viewed?: boolean }) => s.viewed === undefined));
});

test('deleting a session cascades to its comments, views and playlist items', async () => {
  // Every dependent row is created here, so the test does not rely on the ones left by the tests above.
  const col = (await A.client.req('POST', `${base()}/session-playlists`, { name: 'tmp', kind: 'collection' })).json;
  assert.equal((await A.client.req('POST', `${base()}/session-playlists/${col.id}/items`, { sessionId: angry })).status, 204);
  assert.equal((await A.client.req('POST', `${base()}/sessions/${angry}/comments`, { offsetMs: 10, text: 'avant suppression' })).status, 201);
  assert.equal((await A.client.req('POST', `${base()}/sessions/${angry}/view`)).status, 204);
  const count = async (t: string) => (await h.owner.query(`SELECT count(*)::int AS n FROM ${t} WHERE project_id = $1 AND session_id = $2`, [project.id, angry])).rows[0].n;
  for (const t of ['session_comments', 'session_views', 'session_playlist_items']) assert.ok((await count(t)) > 0, `${t} seeded`);
  assert.equal((await A.client.req('DELETE', `${base()}/sessions/${angry}`)).status, 204);
  for (const t of ['session_comments', 'session_views', 'session_playlist_items']) {
    const n = (await h.owner.query(`SELECT count(*)::int AS n FROM ${t} WHERE project_id = $1 AND session_id = $2`, [project.id, angry])).rows[0].n;
    assert.equal(n, 0, t);
  }
});

test('deleting a session revokes its share links, not the links of other sessions or of the project', async () => {
  const sid = `ses_shared_${randomUUID()}`;
  await ingest(sid, ['$pageview']);
  const share = async (body: object) => (await A.client.req('POST', `${base()}/share-links`, { expiresInDays: 1, ...body })).json as { id: string; token: string };
  const mine = await share({ targetKind: 'replay', targetId: sid }), other = await share({ targetKind: 'replay', targetId: calm }), whole = await share({ targetKind: 'project' });
  assert.equal((await A.client.req('DELETE', `${base()}/sessions/${sid}`)).status, 204);
  const list = (await A.client.req('GET', `${base()}/share-links`)).json as { id: string; status: string }[];
  assert.deepEqual([mine, other, whole].map((l) => list.find((x) => x.id === l.id)?.status), ['revoked', 'active', 'active']);
  assert.equal((await new Client(h.base).req('GET', `/api/v1/share/${mine.token}`)).status, 404);
});
