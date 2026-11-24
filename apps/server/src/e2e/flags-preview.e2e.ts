// Flag admin: the evaluation preview uses what the SDK endpoint uses (stored traits), the list pages by cursor, and an MCP key cannot flip a flag by omission.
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
});
