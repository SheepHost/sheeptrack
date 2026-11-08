// Hosted MCP server: private key only, off by default, allow-list, writes behind the project switch + write scope, audited.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string };
let readKey: string;
let writeKey: { id: string; secret: string };

before(async () => {
  h = await start();
  A = await signup(h.base, 'mcp');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'mcp-site' })).json;
  readKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-read', scopes: ['read'] })).json.secret;
  writeKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-write', scopes: ['read', 'write'] })).json;
  await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id) VALUES ($1, $2, $3, 'signup_completed', now(), 'person_1')`, [uuid7(), project.id, A.orgId]);
});
after(() => h?.close());

let id = 0;
const rpc = (key: string, method: string, params?: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
  .req('POST', '/mcp', { jsonrpc: '2.0', id: ++id, method, params });
const tools = async (key: string) => ((await rpc(key, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name);
const call = async (key: string, name: string, args: unknown = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).json.result as { isError?: boolean; content: { text: string }[] };
const settings = (body: unknown) => A.client.req('PUT', `/api/v1/projects/${project.id}/mcp`, body);

test('disabled by default, and dashboard sessions are refused', async () => {
  const r = await rpc(readKey, 'tools/list');
  assert.equal(r.status, 403);
  assert.match(r.json.message, /MCP is disabled/);
  assert.equal((await A.client.req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 403);
  assert.equal((await new Client(h.base).req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await new Client(h.base).req('GET', '/mcp')).status, 405);
});

test('settings: viewers read, admins write, tool names are validated', async () => {
  const s = await A.client.req('GET', `/api/v1/projects/${project.id}/mcp`);
  assert.equal(s.json.mcpEnabled, false);
  assert.match(s.json.url, /\/mcp$/);
  assert.ok(s.json.catalog.some((t: { name: string; write: boolean }) => t.name === 'toggle_flag' && t.write));
  assert.equal((await settings({ mcpTools: ['drop_database'] })).status, 400);
  assert.equal((await new Client(h.base, { authorization: `Bearer ${writeKey.secret}` }).req('PUT', `/api/v1/projects/${project.id}/mcp`, { mcpEnabled: true })).status, 403, 'keys never reach admin routes');
  assert.equal((await settings({ mcpEnabled: true })).status, 200);
});

test('read tools: listed, callable, aggregates only; write tools neither listed nor callable', async () => {
  const names = await tools(readKey);
  assert.ok(names.includes('list_events') && names.includes('install_check'));
  assert.ok(!names.includes('toggle_flag'));

  const ev = await call(readKey, 'list_events');
  assert.ok(!ev.isError, ev.content[0].text);
  assert.deepEqual(JSON.parse(ev.content[0].text).map((e: { name: string }) => e.name), ['signup_completed']);
  assert.ok(!ev.content[0].text.includes('person_1'));

  const denied = await call(readKey, 'toggle_flag', { flagId: '00000000-0000-0000-0000-000000000000' });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /not found/);
});

test('writes: project switch + write-scoped key, audited with the key as actor', async () => {
  const flag = (await A.client.req('POST', `/api/v1/projects/${project.id}/flags`, { key: 'mcp-beta', environment: 'dev' })).json;
  assert.ok(!(await tools(writeKey.secret)).includes('toggle_flag'), 'mcpWrite still off');
  assert.equal((await settings({ mcpWrite: true, mcpTools: ['list_flags', 'toggle_flag'] })).status, 200);
  assert.ok(!(await tools(readKey)).includes('toggle_flag'), 'read key');
  assert.deepEqual(await tools(writeKey.secret), ['list_flags', 'toggle_flag']);

  const r = await call(writeKey.secret, 'toggle_flag', { flagId: flag.id, active: true });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(JSON.parse(r.content[0].text).active, true);
  const { rows } = await h.owner.query(`SELECT actor FROM audit_log WHERE organization_id = $1 AND action = 'flag.toggle' AND target = $2`, [A.orgId, flag.id]);
  assert.deepEqual(rows.map((x) => x.actor), [`api_key:${writeKey.id}`]);
});
