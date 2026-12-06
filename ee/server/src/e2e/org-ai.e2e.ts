// Organization > AI: the organization's Anthropic key, written inside the org's RLS context and never sent back.
// No real key is used: the key is put in the database directly (encrypted, as the PUT route does), the PUT route is only checked
// for the format refusal, which happens before any call to Anthropic.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js';
import { encrypt } from '@sheeptrack/server/core/crypto.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
const ai = (orgId: string) => `/api/v1/organizations/${orgId}/ai`;

before(async () => { h = await start(); await grantModules(h); A = await signup(h.base, 'orgai-a'); B = await signup(h.base, 'orgai-b'); });
after(() => h?.close());

test('status, then remove inside the RLS context; the key never comes back; other orgs cannot touch it', async () => {
  const s0 = await A.client.req('GET', ai(A.orgId));
  assert.equal(s0.status, 200, s0.text);
  assert.equal(s0.json.keyHint, null);
  assert.match(s0.headers.get('cache-control') ?? '', /no-store/);

  assert.equal((await A.client.req('PUT', `${ai(A.orgId)}/key`, { apiKey: 'not-an-anthropic-key-at-all' })).status, 400);

  await h.owner.query('UPDATE organizations SET ai_api_key = $1, ai_api_key_hint = $2, ai_api_key_set_at = now() WHERE id = $3', [encrypt('sk-ant-e2e-secret-WXYZ'), 'WXYZ', A.orgId]);
  const s1 = await A.client.req('GET', ai(A.orgId));
  assert.equal(s1.json.source, 'organization');
  assert.equal(s1.json.keyHint, 'WXYZ');
  assert.ok(!s1.text.includes('sk-ant-e2e-secret'));
  const org = await A.client.req('PATCH', `/api/v1/organizations/${A.orgId}`, { name: 'renamed' });
  assert.equal(org.status, 200, org.text);
  assert.ok(!('aiApiKey' in org.json), 'PATCH must not return the encrypted key');

  // Another organization: neither reads nor removes it.
  assert.ok([403, 404].includes((await B.client.req('GET', ai(A.orgId))).status));
  assert.ok([403, 404].includes((await B.client.req('DELETE', `${ai(A.orgId)}/key`)).status));

  const del = await A.client.req('DELETE', `${ai(A.orgId)}/key`);
  assert.equal(del.status, 200, del.text);
  assert.equal(del.json.keyHint, null);
  const row = await h.owner.query('SELECT ai_api_key FROM organizations WHERE id = $1', [A.orgId]);
  assert.equal(row.rows[0].ai_api_key, null);
  const audit = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/audit`);
  assert.ok(audit.json.some((a: { action: string }) => a.action === 'organization.ai_key.remove'));
});
