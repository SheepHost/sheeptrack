// Module guards through the real HTTP stack. The subscription answers (EntitlementsService, here replaced by a table) take modules
// away from organization A only; B keeps everything. billing.e2e.ts covers the real Stripe-driven answers.
// Works with and without the commercial edition.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_KEYS } from '../modules/keys.js';
import { Client, editionProvides, grantModules, signup, ssoLoaded, start, type Harness } from './harness.js';

const denied = new Set<string>();

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;

before(async () => {
  h = await start();
  await grantModules(h, (orgId, key) => !denied.has(`${orgId}:${key}`));
  A = await signup(h.base, 'mod-a');
  B = await signup(h.base, 'mod-b');
  denied.add(`${A.orgId}:sso`).add(`${A.orgId}:ai_replay`);
});
after(() => h?.close());

test('GET /modules tells each organization what it has; a stranger gets a 404', async () => {
  const a = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.json.modules, Object.fromEntries(MODULE_KEYS.map((k) => [k, k !== 'sso' && k !== 'ai_replay'])));
  assert.equal(a.json.license, null);
  const b = await B.client.req('GET', `/api/v1/organizations/${B.orgId}/modules`);
  assert.ok(Object.values(b.json.modules).every(Boolean));
  assert.equal((await B.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`)).status, 404);
});

test('sso (commercial edition only): the routes are absent in the community edition', async (t) => {
  if (await ssoLoaded()) return t.skip('edition loaded: covered by the test below and by ee/server/src/e2e/sso.e2e.ts');
  const base = `/api/v1/organizations/${B.orgId}/sso`;
  assert.equal((await B.client.req('GET', base)).status, 404);
  assert.equal((await B.client.req('PUT', base, { issuer: 'https://idp.example.com', clientId: 'x', clientSecret: 'y' })).status, 404);
  assert.equal((await B.client.req('DELETE', base)).status, 404);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/auth/sso/login?email=a@acme.example')).status, 404);
});

test('sso: setting it up is a 402 for A with a stable body, B gets past the guard; reading and removing stay open for A', async (t) => {
  if (!(await ssoLoaded())) return t.skip('community edition: the routes are in ee/');
  const body = { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' }; // refused later (https), which proves the guard let it through
  const a = await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/sso`, body);
  assert.equal(a.status, 402, a.text);
  assert.deepEqual(a.json, { statusCode: 402, error: 'module_required', module: 'sso', message: 'The "sso" module is not part of this plan or licence' });
  assert.equal((await A.client.req('POST', `/api/v1/organizations/${A.orgId}/sso/domains`, { domain: 'acme.example.com' })).status, 402);
  assert.equal((await B.client.req('PUT', `/api/v1/organizations/${B.orgId}/sso`, body)).status, 400);
  const read = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/sso`);
  assert.equal(read.status, 200);
  assert.equal(read.json.moduleActive, false, 'the dashboard is told the setup is frozen');
  assert.equal((await B.client.req('GET', `/api/v1/organizations/${B.orgId}/sso`)).json.moduleActive, true);
  assert.notEqual((await new Client(h.base).req('GET', '/api/v1/auth/sso/login?email=nobody@acme.example')).status, 402, 'sign-in is not gated');
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/sso`)).status, 204);
});

/** A plain Nest "no such route" 404, as opposed to a 404 answered by a route. */
const noRoute = (r: { status: number; json: any; text: string }, what: string) => {
  assert.equal(r.status, 404, `${what}: ${r.text}`);
  assert.match(String(r.json?.message), /^Cannot /, `${what}: ${r.text}`);
};

test('ai_replay: the per-organization key routes of the old version are gone for good', async () => {
  for (const c of [A, B]) {
    for (const [method, path] of [
      ['GET', `/api/v1/organizations/${c.orgId}/ai`], ['PUT', `/api/v1/organizations/${c.orgId}/ai/key`], ['DELETE', `/api/v1/organizations/${c.orgId}/ai/key`],
    ] as const) noRoute(await c.client.req(method, path, method === 'PUT' ? {} : undefined), `${method} ${path}`);
  }
  const mods = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`)).json.modules;
  assert.ok('ai_replay' in mods);
});

test('ai_replay (commercial edition only): the summary routes are absent in the community edition', async (t) => {
  if (await editionProvides('ai_replay')) return t.skip('edition loaded: covered by the test below and by ee/server/src/e2e/replay-ai.e2e.ts');
  const p = (await B.client.req('POST', '/api/v1/projects', { name: 'm' })).json;
  for (const [method, path] of [
    ['GET', `/api/v1/projects/${p.id}/sessions/ses_none/ai-summary`], ['POST', `/api/v1/projects/${p.id}/sessions/ses_none/ai-summary`],
    ['GET', `/api/v1/organizations/${B.orgId}/ai-summaries`], ['GET', '/api/v1/operator/ai-summaries'],
  ] as const) noRoute(await B.client.req(method, path, method === 'POST' ? {} : undefined), `${method} ${path}`);
});

test('ai_replay: A gets a 402 module_required on every summary route, B gets past the guard', async (t) => {
  if (!(await editionProvides('ai_replay'))) return t.skip('community edition: the routes are in ee/');
  const pa = (await A.client.req('POST', '/api/v1/projects', { name: 'm' })).json;
  const pb = (await B.client.req('POST', '/api/v1/projects', { name: 'm' })).json;
  for (const method of ['GET', 'POST'] as const) {
    const a = await A.client.req(method, `/api/v1/projects/${pa.id}/sessions/ses_none/ai-summary`, method === 'POST' ? {} : undefined);
    assert.equal(a.status, 402, a.text);
    assert.equal(a.json.error, 'module_required');
    assert.equal(a.json.module, 'ai_replay');
    const b = await B.client.req(method, `/api/v1/projects/${pb.id}/sessions/ses_none/ai-summary`, method === 'POST' ? {} : undefined);
    assert.equal(b.status, 404, b.text);
    assert.doesNotMatch(String(b.json?.message), /^Cannot /, 'the route answered: the session does not exist');
  }
  assert.equal((await A.client.req('GET', `/api/v1/organizations/${A.orgId}/ai-summaries`)).status, 402);
  assert.equal((await B.client.req('GET', `/api/v1/organizations/${B.orgId}/ai-summaries`)).status, 200);
});
