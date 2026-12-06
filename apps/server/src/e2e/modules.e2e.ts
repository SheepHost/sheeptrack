// Module guards through the real HTTP stack. A fake billing source (what the hosted offer will plug in under ORG_MODULE_SOURCE)
// takes modules away from organization A only; B keeps everything. Works with and without the commercial edition.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Global, Module } from '@nestjs/common';
import { ORG_MODULE_SOURCE } from '../modules/gate.js';
import type { ModuleKey } from '../modules/keys.js';
import { signup, start, type Harness } from './harness.js';

const denied = new Set<string>();
@Global()
@Module({ providers: [{ provide: ORG_MODULE_SOURCE, useValue: { hasModule: (orgId: string, key: ModuleKey) => !denied.has(`${orgId}:${key}`) } }], exports: [ORG_MODULE_SOURCE] })
class FakeBilling {}

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let hasEdition = false;

before(async () => {
  h = await start([FakeBilling]);
  A = await signup(h.base, 'mod-a');
  B = await signup(h.base, 'mod-b');
  denied.add(`${A.orgId}:sso`).add(`${A.orgId}:ai_replay`);
  // The public spec lists the ai-summary routes only when the commercial edition is loaded.
  hasEdition = JSON.stringify((await A.client.req('GET', '/api/v1/openapi.json')).json.paths).includes('ai-summary');
});
after(() => h?.close());

test('GET /modules tells each organization what it has; a stranger gets a 404', async () => {
  const a = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.json.modules, { ai_replay: false, extended_replay: true, s3_export: true, sso: false, audit_log_advanced: true });
  assert.equal(a.json.license, null);
  const b = await B.client.req('GET', `/api/v1/organizations/${B.orgId}/modules`);
  assert.ok(Object.values(b.json.modules).every(Boolean));
  assert.equal((await B.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`)).status, 404);
});

test('sso: setting it up is a 402 for A with a stable body, B gets past the guard; reading and removing stay open for A', async () => {
  const body = { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' }; // refused later (https), which proves the guard let it through
  const a = await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/sso`, body);
  assert.equal(a.status, 402, a.text);
  assert.deepEqual(a.json, { statusCode: 402, error: 'module_required', module: 'sso', message: 'The "sso" module is not part of this plan or licence' });
  assert.equal((await A.client.req('POST', `/api/v1/organizations/${A.orgId}/sso/domains`, { domain: 'acme.example.com' })).status, 402);
  assert.equal((await B.client.req('PUT', `/api/v1/organizations/${B.orgId}/sso`, body)).status, 400);
  assert.equal((await A.client.req('GET', `/api/v1/organizations/${A.orgId}/sso`)).status, 200);
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/sso`)).status, 204);
});

test('ai_replay: 402 for A when the edition is installed, 404 (route absent) in the community edition; B is served', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: 'm' })).json;
  const q = (await B.client.req('POST', '/api/v1/projects', { name: 'm' })).json;
  const a = await A.client.req('GET', `/api/v1/projects/${p.id}/sessions/ses_none/ai-summary`);
  const b = await B.client.req('GET', `/api/v1/projects/${q.id}/sessions/ses_none/ai-summary`);
  assert.equal(a.status, hasEdition ? 402 : 404, a.text);
  assert.equal(b.status, 404, b.text); // B passes the guard: the session itself does not exist
  if (hasEdition) assert.equal(a.json.module, 'ai_replay');
});
