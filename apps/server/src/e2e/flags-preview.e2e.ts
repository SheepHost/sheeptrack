// Flag admin: the evaluation preview uses what the SDK endpoint uses (stored traits) and its throttle, the list pages by cursor, and an MCP key cannot flip a flag by omission.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string };
const base = () => `/api/v1/projects/${project.id}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'flagprev');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'flag-preview' })).json;
});
after(() => h?.close());

test('preview: a rule on a stored trait gives the answer the SDK gets, typed properties lose against the trait', async () => {
  const flag = (await A.client.req('POST', `${base()}/flags`, {
    key: 'pro-only', environment: 'dev', active: true, rolloutPercent: 100, filters: [{ conditions: [{ property: 'plan', operator: 'eq', value: 'pro' }] }],
  })).json;
  await h.owner.query(`INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen) VALUES ($1, $2, 'pro-user', '{"plan":"pro"}', now(), now())`, [project.id, A.orgId]);
  const ev = (distinctId: string, properties?: object) => A.client.req('POST', `${base()}/flags/${flag.id}/evaluate`, { distinctId, properties });

  assert.equal((await ev('pro-user')).json.enabled, true, 'trait alone');
  assert.equal((await ev('pro-user', { plan: 'free' })).json.enabled, true, 'the stored trait wins over the typed property');
  assert.equal((await ev('someone-else')).json.enabled, false, 'no trait, no match');
  assert.equal((await ev('someone-else', { plan: 'pro' })).json.enabled, true, 'a typed property still counts when nothing is stored');
  assert.equal((await A.client.req('POST', `${base()}/flags/${flag.id}/evaluate`, { distinctId: 'x', properties: [] })).status, 400, 'properties must be an object');
});

test('list: the body stays an array, X-Next-Cursor chains the pages, a bad limit or cursor is a 400', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await A.client.req('POST', `${base()}/flags`, { key: `page-${i}`, environment: 'dev' })).status, 201);
  const total = (await A.client.req('GET', `${base()}/flags`)).json.length as number;
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const r: Awaited<ReturnType<Client['req']>> = await A.client.req('GET', `${base()}/flags?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
    assert.equal(r.status, 200, r.text);
    assert.ok(Array.isArray(r.json));
    seen.push(...r.json.map((f: { id: string }) => f.id));
    cursor = r.headers.get('x-next-cursor');
    pages++;
  } while (cursor);
  assert.equal(seen.length, total);
  assert.equal(new Set(seen).size, total, 'no repeat');
  assert.equal(pages, Math.ceil(total / 2));
  assert.equal((await A.client.req('GET', `${base()}/flags?limit=${total}`)).headers.get('x-next-cursor'), null, 'one full page: no next page');
  for (const q of ['limit=0', 'limit=501', 'limit=abc', 'cursor=nope']) assert.equal((await A.client.req('GET', `${base()}/flags?${q}`)).status, 400, q);
});

test('list: deleting the flag a cursor came from between two pages loses nothing, and a forged cursor is a 400', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await A.client.req('POST', `${base()}/flags`, { key: `cursor-del-${i}`, environment: 'dev' })).json.id);
  const page = (cursor?: string) => A.client.req('GET', `${base()}/flags?q=cursor-del-&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
  const p1 = await page();
  assert.deepEqual(p1.json.map((f: { key: string }) => f.key), ['cursor-del-0', 'cursor-del-1']);
  const c1 = p1.headers.get('x-next-cursor')!;
  assert.ok(c1);
  assert.equal((await A.client.req('DELETE', `${base()}/flags/${ids[1]}`)).status, 204);
  const p2 = await page(c1);
  assert.deepEqual(p2.json.map((f: { key: string }) => f.key), ['cursor-del-2', 'cursor-del-3'], 'the id-based cursor answered [] and no X-Next-Cursor here');
  const c2 = p2.headers.get('x-next-cursor')!;
  assert.ok(c2);
  assert.deepEqual((await page(c2)).json.map((f: { key: string }) => f.key), ['cursor-del-4']);
  // An id of an existing flag, or any value that is not a cursor the server issued, is refused.
  for (const bad of [ids[0], Buffer.from(JSON.stringify(['k', 'staging'])).toString('base64url'), `${c1}=`]) assert.equal((await page(bad)).status, 400, bad);
});

test('preview: the SDK throttle applies per distinct id (burst 10), other ids and the list are unaffected', async () => {
  const flag = (await A.client.req('POST', `${base()}/flags`, { key: 'throttled', environment: 'dev', active: true })).json;
  const ev = (distinctId: string) => A.client.req('POST', `${base()}/flags/${flag.id}/evaluate`, { distinctId });
  const statuses: number[] = [];
  let limited: Awaited<ReturnType<Client['req']>> | undefined;
  for (let i = 0; i < 14; i++) { const r = await ev('probed-person'); statuses.push(r.status); if (r.status === 429) limited ??= r; }
  assert.ok(statuses.slice(0, 10).every((x) => x === 200), `the first ten pass: ${statuses}`);
  assert.ok(statuses.slice(10).some((x) => x === 429), `then it stops: ${statuses}`);
  assert.ok(Number(limited!.headers.get('retry-after')) >= 1, 'with a Retry-After');
  assert.equal((await ev('another-person')).status, 200);
  assert.equal((await A.client.req('GET', `${base()}/flags`)).status, 200);
});

test('mcp: toggle_flag without "active" is refused and the flag is left as it was', async () => {
  const key = (await A.client.req('POST', `${base()}/api-keys`, { name: 'agent', scopes: ['read', 'write'] })).json.secret;
  assert.equal((await A.client.req('PUT', `${base()}/mcp`, { mcpEnabled: true, mcpWrite: true, mcpTools: ['list_flags', 'toggle_flag'] })).status, 200);
  const call = async (name: string, args: unknown) => (await new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
    .req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).json.result as { isError?: boolean; content: { text: string }[] };
  const flag = (await A.client.req('POST', `${base()}/flags`, { key: 'retry-safe', environment: 'dev', active: false })).json;
  assert.equal((await call('toggle_flag', { flagId: flag.id })).isError, true);
  assert.equal((await A.client.req('GET', `${base()}/flags/${flag.id}`)).json.active, false);
  for (let i = 0; i < 2; i++) assert.equal(JSON.parse((await call('toggle_flag', { flagId: flag.id, active: true })).content[0].text).active, true, 'repeating the call keeps the state');
  const list = JSON.parse((await call('list_flags', {})).content[0].text);
  assert.equal(list.truncated, false);
  assert.ok(Array.isArray(list.items) && list.items.some((f: { key: string }) => f.key === 'retry-safe'));
  // limit and the opaque cursor: every flag comes once, whatever the page size.
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 50; pages++) {
    const p = JSON.parse((await call('list_flags', { limit: 2, ...(cursor ? { cursor } : {}) })).content[0].text);
    seen.push(...p.items.map((f: { id: string }) => f.id));
    if (!p.truncated) { assert.equal(p.nextCursor, null); break; }
    assert.ok(p.nextCursor);
    cursor = p.nextCursor;
  }
  assert.equal(new Set(seen).size, seen.length, 'no repeat');
  assert.equal(seen.length, (await A.client.req('GET', `${base()}/flags`)).json.length, 'none missing');
  assert.equal((await call('list_flags', { cursor: 'nope' })).isError, true, 'a forged cursor is an error, not an empty list');
});

test('limits: too many conditions or list values are a 400 on save; the public route ignores oversized properties', async () => {
  const create = (key: string, filters: unknown) => A.client.req('POST', `${base()}/flags`, { key, environment: 'dev', active: true, rolloutPercent: 100, filters });
  const conds = (n: number) => Array.from({ length: n }, (_, i) => ({ property: `p${i}`, operator: 'is_set' }));
  assert.equal((await create('bounds-ok', [{ conditions: conds(50) }, { conditions: conds(50) }, { conditions: conds(50) }, { conditions: conds(50) }])).status, 201);
  assert.equal((await create('bounds-many', [{ conditions: conds(50) }, { conditions: conds(50) }, { conditions: conds(50) }, { conditions: conds(50) }, { conditions: conds(1) }])).status, 400);
  assert.equal((await create('bounds-list', [{ conditions: [{ property: 'plan', operator: 'in', value: Array.from({ length: 501 }, (_, i) => String(i)) }] }])).status, 400);
  assert.equal((await create('bounds-long', [{ conditions: [{ property: 'plan', operator: 'contains', value: 'x'.repeat(1025) }] }])).status, 400);
  const big = await create('bounds-big', [{ conditions: [{ property: 'plan', operator: 'contains', value: 'pro' }] }]);
  assert.equal(big.status, 201);
  // public route: a huge or non-scalar property reads as "not set", no error
  const sdk = new Client(h.base);
  const pub = (await A.client.req('GET', `/api/v1/projects/${project.id}`)).json.publicKey as string;
  const r = await sdk.req('POST', '/i/v1/flags', { api_key: pub, distinct_id: 'bounds-user', properties: { plan: 'pro'.repeat(2000) } });
  assert.equal(r.status, 200, r.text);
  const ok = await sdk.req('POST', '/i/v1/flags', { api_key: pub, distinct_id: 'bounds-user2', environment: 'dev', properties: { plan: 'pro' } });
  assert.equal(ok.json.flags['bounds-big'].enabled, true);
});
