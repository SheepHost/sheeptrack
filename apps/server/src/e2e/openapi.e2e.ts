// The public OpenAPI document: only what a private key reaches, stable operation ids, scopes that match the guard.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { API_KEY_SCOPES } from '../auth/scopes.js';
import { Client, signup, start, type Harness } from './harness.js';

/** Operations that exist only with ee/ (module ai_replay). */
const EE_OPERATIONS = ['replayAiGet', 'replayAiGenerate'];
const SNAPSHOT = new URL('../../openapi/operations.txt', import.meta.url);

let h: Harness;
let spec: any;
const ops: { method: string; path: string; id: string; op: any }[] = [];

before(async () => {
  h = await start();
  spec = (await new Client(h.base).req('GET', '/api/v1/openapi.json')).json;
  for (const [path, item] of Object.entries<any>(spec.paths)) for (const [method, op] of Object.entries<any>(item)) ops.push({ method: method.toUpperCase(), path, id: op.operationId, op });
});
after(() => h?.close());

test('served without authentication, also as /api/docs-json, with the API key scheme', async () => {
  assert.equal(spec.info.title, 'SheepTrack API');
  assert.match(spec.openapi, /^3\./);
  assert.deepEqual(Object.keys(spec.components.securitySchemes), ['apiKey']);
  assert.deepEqual((await new Client(h.base).req('GET', '/api/docs-json')).json.paths, spec.paths);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/openapi.json', {})).status, 404, 'GET only');
  assert.ok(ops.length > 60);
});

test('every operation has a unique camelCase id, a summary, the key scheme, scopes the keys can hold and the shared errors', () => {
  assert.equal(new Set(ops.map((o) => o.id)).size, ops.length, 'operation ids are unique');
  for (const { method, path, id, op } of ops) {
    const at = `${method} ${path}`;
    assert.match(id, /^[a-z][A-Za-z0-9]+$/, `${at}: operationId ${id}`);
    assert.ok(op.summary?.trim(), `${at} (${id}) has no summary: add it to @ApiOperation or openapi/summaries.ts`);
    assert.deepEqual(op.security, [{ apiKey: [] }], at);
    assert.ok(op['x-required-scopes'].length >= 1 && op['x-required-scopes'].every((s: string) => API_KEY_SCOPES.includes(s)), `${at}: scopes ${op['x-required-scopes']}`);
    for (const code of ['401', '403', '429']) assert.ok(op.responses[code], `${at}: ${code}`);
    for (const [code, r] of Object.entries<any>(op.responses)) assert.ok(r.description, `${at} ${code} has a description`);
  }
});

test('no admin, auth, organization or MCP route leaks into the public document', () => {
  for (const { path } of ops) assert.match(path, /^\/api\/v1\/(projects|sourcemaps)(\/|$)/, path);
  const has = (method: string, re: RegExp) => ops.some((o) => o.method === method && re.test(o.path));
  assert.ok(!has('POST', /\/api-keys/) && !has('GET', /\/api-keys/), 'key management');
  assert.ok(!has('GET', /^\/api\/v1\/projects\/\{projectId\}\/members$/), 'project members');
  assert.ok(!ops.some((o) => /\/mcp$/.test(o.path)), 'mcp settings');
  assert.ok(!ops.some((o) => /\/(consent|persons|billing|operator|sso|auth|support)/.test(o.path)), 'admin areas');
});

test('referenced schemas exist (also from inside other schemas) and unreferenced ones are dropped', () => {
  const refsIn = (node: unknown) => new Set([...JSON.stringify(node).matchAll(/#\/components\/schemas\/(\w+)/g)].map((m) => m[1]));
  const fromPaths = refsIn(spec.paths);
  const fromSchemas = refsIn(spec.components.schemas);
  for (const r of new Set([...fromPaths, ...fromSchemas])) assert.ok(spec.components.schemas[r], `schema ${r} is referenced but missing`);
  for (const name of Object.keys(spec.components.schemas)) assert.ok(fromPaths.has(name) || fromSchemas.has(name), `orphan schema ${name}`);
});

test('what the document promises is what the guard allows: a read key is never refused on a listed GET', async () => {
  const owner = await signup(h.base, 'oas');
  const project = (await owner.client.req('POST', '/api/v1/projects', { name: 'oas-site' })).json;
  const key = (await owner.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'read', scopes: ['read'] })).json.secret;
  const c = new Client(h.base, { authorization: `Bearer ${key}` });
  const checked: string[] = [];
  for (const { method, path, op } of ops) {
    if (method !== 'GET' || path.endsWith('/live') || /\{(?!projectId\})/.test(path)) continue;
    const r = await c.req('GET', path.replace('{projectId}', project.id));
    assert.ok(![401, 403].includes(r.status), `GET ${path} answered ${r.status}: ${r.text.slice(0, 120)} (needs ${op['x-required-scopes']})`);
    checked.push(path);
  }
  assert.ok(checked.length > 20, `only ${checked.length} GET routes probed`);
});

test('operation ids and scopes match the snapshot: a rename or a scope change is deliberate (UPDATE_OPENAPI=1 rewrites it)', () => {
  const lines = ops.map((o) => `${o.method} ${o.path} ${o.id} [${o.op['x-required-scopes'].join('|')}]`).sort();
  const text = `${lines.join('\n')}\n`;
  // The snapshot is taken with the commercial edition. Without it (community edition) its operations are absent, and only they.
  const edition = ops.some((o) => o.id === EE_OPERATIONS[0]);
  if (process.env.UPDATE_OPENAPI) {
    assert.ok(edition, 'regenerate the snapshot with the commercial edition loaded (ee/ present, SHEEPTRACK_EE not off)');
    writeFileSync(SNAPSHOT, text);
    return;
  }
  const expected = readFileSync(SNAPSHOT, 'utf8').split('\n').filter((l) => edition || !EE_OPERATIONS.some((id) => l.includes(` ${id} [`))).join('\n');
  assert.equal(text, expected, 'public operations changed: review the diff, then run the e2e with UPDATE_OPENAPI=1');
});
