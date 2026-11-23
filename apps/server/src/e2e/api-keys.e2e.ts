// Private API keys: resource scopes, per-key rate limit with RateLimit-* headers, MCP not throttled twice.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client, signup, start, type Harness } from './harness.js';

// Read when the app boots (harness imports it lazily). 1 token/s, burst 10: eleven concurrent requests leave exactly one refused.
process.env.API_RATE_PER_SECOND = '1';
process.env.API_RATE_BURST = '10';
process.env.API_UPLOAD_RATE_PER_SECOND = '1';
process.env.API_UPLOAD_RATE_BURST = '20';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string };

before(async () => {
  h = await start();
  A = await signup(h.base, 'keys');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'keys-site' })).json;
});
after(() => h?.close());

const mint = async (scopes: string[]) => (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: scopes.join('+'), scopes })).json as { id: string; secret: string };
const as = (key: string) => new Client(h.base, { authorization: `Bearer ${key}` });
const p = (path: string) => `/api/v1/projects/${project.id}${path}`;

test('key creation validates the scopes: unknown, empty and duplicated are refused', async () => {
  const create = (scopes: unknown) => A.client.req('POST', p('/api-keys'), { name: 'x', scopes });
  assert.equal((await create(['flags:write'])).status, 201);
  assert.equal((await create(['flags:admin'])).status, 400);
  assert.equal((await create(['flags'])).status, 400);
  assert.equal((await create([])).status, 400);
  assert.equal((await create(['read', 'read'])).status, 400);
});

test('flags:write alone: creates and toggles flags, cannot read them, analytics or project settings', async () => {
  const k = await mint(['flags:write']);
  const c = as(k.secret);
  const flag = await c.req('POST', p('/flags'), { key: 'scoped-beta', environment: 'dev' });
  assert.equal(flag.status, 201, flag.text);
  assert.equal((await c.req('POST', p(`/flags/${flag.json.id}/toggle`), { active: true })).status, 200);
  const noRead = await c.req('GET', p('/flags'));
  assert.equal(noRead.status, 403);
  assert.match(noRead.json.message, /"flags:read" \(or "read"\)/);
  assert.equal((await c.req('POST', p('/analytics/web'), {})).status, 403, 'other area');
  assert.equal((await c.req('GET', p('/events/names'))).status, 403, 'other area, read');
  assert.equal((await c.req('GET', `/api/v1/projects/${project.id}`)).status, 403, 'no resource: wildcards only');
});

test('analytics:read alone: reads analytics, cannot write flags or read them', async () => {
  const c = as((await mint(['analytics:read'])).secret);
  assert.equal((await c.req('GET', p('/events/names'))).status, 200);
  assert.equal((await c.req('POST', p('/analytics/web'), { filters: { lastDays: 7 } })).status, 201);
  assert.equal((await c.req('POST', p('/flags'), { key: 'nope', environment: 'dev' })).status, 403);
  assert.equal((await c.req('GET', p('/flags'))).status, 403);
});

test('wildcards behave as before: read reads every area and writes nothing; write writes every area', async () => {
  const r = as((await mint(['read'])).secret);
  assert.equal((await r.req('GET', p('/flags'))).status, 200);
  assert.equal((await r.req('GET', p('/events/names'))).status, 200);
  assert.equal((await r.req('POST', p('/flags'), { key: 'ro', environment: 'dev' })).status, 403);
  const w = as((await mint(['read', 'write'])).secret);
  assert.equal((await w.req('POST', p('/flags'), { key: 'rw', environment: 'dev' })).status, 201);
});

test('a revoked key is refused at once', async () => {
  const k = await mint(['read']);
  assert.equal((await as(k.secret).req('GET', p('/flags'))).status, 200);
  assert.equal((await A.client.req('DELETE', p(`/api-keys/${k.id}`))).status, 204);
  assert.equal((await as(k.secret).req('GET', p('/flags'))).status, 401);
});

test('rate limit: the burst passes, burst + 1 gets 429 with Retry-After and RateLimit-* headers', async () => {
  const c = as((await mint(['read'])).secret);
  const rs = await Promise.all(Array.from({ length: 11 }, () => c.req('GET', p('/flags'))));
  assert.equal(rs.filter((r) => r.status === 200).length, 10);
  const limited = rs.filter((r) => r.status === 429);
  assert.equal(limited.length, 1);
  assert.equal(limited[0].headers.get('retry-after'), '1');
  assert.equal(limited[0].headers.get('ratelimit-limit'), '10');
  assert.equal(limited[0].headers.get('ratelimit-remaining'), '0');
  assert.match(limited[0].json.message, /rate limit exceeded/);
  const ok = rs.find((r) => r.status === 200)!;
  assert.equal(ok.headers.get('ratelimit-limit'), '10');
  assert.ok(Number(ok.headers.get('ratelimit-remaining')) <= 9);
  // The bucket is per key: another key, and a dashboard session, are unaffected.
  assert.equal((await as((await mint(['read'])).secret).req('GET', p('/flags'))).status, 200);
  for (let i = 0; i < 8; i++) assert.equal((await A.client.req('GET', p('/flags'))).status, 200);
});

test('an out-of-scope call is not a free probe: the 403s count against the limit too', async () => {
  const c = as((await mint(['flags:write'])).secret);
  const rs = await Promise.all(Array.from({ length: 11 }, () => c.req('GET', p('/flags'))));
  assert.equal(rs.filter((r) => r.status === 403).length, 10);
  assert.equal(rs.filter((r) => r.status === 429).length, 1);
});

test('MCP keeps its own limit: more calls than the REST burst still pass', async () => {
  assert.equal((await A.client.req('PUT', p('/mcp'), { mcpEnabled: true })).status, 200);
  const c = new Client(h.base, { authorization: `Bearer ${(await mint(['read'])).secret}`, accept: 'application/json, text/event-stream' });
  const rs = await Promise.all(Array.from({ length: 15 }, (_, i) => c.req('POST', '/mcp', { jsonrpc: '2.0', id: i + 1, method: 'tools/list' })));
  assert.deepEqual(rs.map((r) => r.status), Array(15).fill(200));
  assert.equal(rs[0].headers.get('ratelimit-limit'), null, 'no REST headers on /mcp');
});

test('MCP with resource scopes: flags:read lists the flag read tool, a write-only key the write tools, a key without read or write is refused', async () => {
  const rpc = (key: string, method: string) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' }).req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method });
  const names = (r: Awaited<ReturnType<typeof rpc>>) => r.json.result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names(await rpc((await mint(['flags:read'])).secret, 'tools/list')), ['list_flags']);
  const writeOnly = (await mint(['flags:write'])).secret;
  const none = await rpc(writeOnly, 'tools/list');
  assert.equal(none.status, 200, 'the key is let in');
  assert.equal(none.json.error?.code, -32601, 'project write switch off: no tool registered, so the server offers none at all');
  assert.equal((await A.client.req('PUT', p('/mcp'), { mcpWrite: true, mcpTools: ['list_flags', 'toggle_flag', 'set_flag_rollout', 'set_issue_status'] })).status, 200);
  assert.deepEqual(names(await rpc(writeOnly, 'tools/list')), ['toggle_flag', 'set_flag_rollout'], 'only its own area, writes only');
  assert.equal((await rpc((await mint(['export'])).secret, 'tools/list')).status, 403);
  assert.equal((await rpc((await mint(['sourcemaps'])).secret, 'tools/list')).status, 403);
});

test('source map uploads have a larger bucket of their own: 15 files pass (burst 10 elsewhere), 40 files hit the limit', async () => {
  const key = (await mint(['sourcemaps'])).secret;
  const cli = fileURLToPath(new URL('../../../../packages/cli/bin/sheeptrack.mjs', import.meta.url));
  const run = async (count: number) => {
    const dir = await mkdtemp(join(tmpdir(), 'st-maps-'));
    try {
      await mkdir(join(dir, 'assets'));
      for (let i = 0; i < count; i++) await writeFile(join(dir, 'assets', `chunk-${count}-${i}.js.map`), JSON.stringify({ version: 3, sources: [`s${i}.ts`], names: [], mappings: 'AAAA' }));
      return await promisify(execFile)(process.execPath, [cli, 'sourcemaps', 'upload', '--release', '9.9.9', '--dir', dir, '--url', h.base, '--key', key]).then((r) => ({ code: 0, out: r.stdout + r.stderr }), (e) => ({ code: e.code as number, out: `${e.stdout}${e.stderr}` }));
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const ok = await run(15);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /15\/15 files uploaded/);
  // 20 tokens, 1/s: the 15 above left about 5, so 40 more cannot all pass. The route is not unlimited.
  const over = await run(40);
  assert.equal(over.code, 1);
  assert.match(over.out, /HTTP 429/);
});
