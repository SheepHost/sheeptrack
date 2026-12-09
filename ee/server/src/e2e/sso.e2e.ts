// Organization SSO (module `sso`, FR-ORG-09): secret at rest, DNS proof, enforcement, and what happens to an enforced organization
// that loses the module (enforcement and SSO sign-in stay, the setup is frozen, owners can still switch enforcement off or remove SSO).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js';

// The SSO issuer check resolves the host (SSRF guard): answer id.example.com with a public IP, keep the rest real.
const realLookup = dns.lookup;
(dns as { lookup: unknown }).lookup = (host: string, o: object) => (host === 'id.example.com' ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : (realLookup as (...a: unknown[]) => unknown)(host, o));
syncBuiltinESMExports();

const PASSWORD = 'correct horse battery';
const OPERATOR_EMAIL = `sso-operator-${randomUUID()}@e2e.test`;
process.env.OPERATOR_EMAILS = OPERATOR_EMAIL;

let h: Harness;
/** Organizations that lost the module. */
const denied = new Set<string>();
const mails: { to: string; text: string }[] = [];
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  const { MailerService } = await import('@sheeptrack/server/core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, _s: string, text: string) => void mails.push({ to, text });
  await grantModules(h, (orgId) => !denied.has(orgId));
});
after(() => h?.close());

/** Signs up with an address on a given domain (the harness does not require e-mail verification). */
async function memberOn(domain: string, label: string) {
  const c = new Client(h.base);
  const email = `${label}-${randomUUID().slice(0, 8)}@${domain}`;
  const r = await c.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `${label}-org-${randomUUID()}` });
  assert.equal(r.status, 201, r.text);
  return { client: c, email, userId: r.json.user.id as string, orgId: r.json.currentOrganizationId as string };
}

test('client secret encrypted at rest and never returned, domain needs a DNS proof', async () => {
  const { decrypt } = await import('@sheeptrack/server/core/crypto.js');
  const A = await signup(h.base, 'sso');
  const base = `/api/v1/organizations/${A.orgId}/sso`;
  const secret = `very-secret-${randomUUID()}`;
  assert.equal((await A.client.req('PUT', base, { issuer: 'http://id.example.com', clientId: 'c', clientSecret: secret })).status, 400, 'https only');
  const put = await A.client.req('PUT', base, { issuer: 'https://id.example.com/', clientId: 'client-1', clientSecret: secret });
  assert.equal(put.status, 200, put.text);
  assert.ok(!put.text.includes(secret));
  const row = (await q(`SELECT client_secret_enc FROM sso_connections WHERE organization_id=$1`, [A.orgId])).rows[0].client_secret_enc as string;
  assert.ok(!row.includes(secret) && !Buffer.from(row.split('.').at(-1)!, 'base64url').includes(secret), 'ciphertext at rest');
  assert.equal(decrypt(row), secret);
  const get = await A.client.req('GET', base);
  assert.ok(!get.text.includes(secret) && !get.text.includes(row));
  assert.equal(get.json.connection.hasSecret, true);
  assert.match(get.json.redirectUri, /\/api\/v1\/auth\/sso\/callback$/);
  const upd = await A.client.req('PUT', base, { issuer: 'https://id.example.com', clientId: 'client-2' });
  assert.equal(upd.status, 200, 'secret kept when omitted');
  assert.equal(decrypt((await q(`SELECT client_secret_enc FROM sso_connections WHERE organization_id=$1`, [A.orgId])).rows[0].client_secret_enc), secret);

  const domain = `sso-${randomUUID().slice(0, 8)}.example.com`;
  const add = await A.client.req('POST', `${base}/domains`, { domain });
  assert.equal(add.status, 201, add.text);
  assert.equal(add.json.dnsRecord.name, `_sheeptrack-verify.${domain}`);
  assert.equal((await A.client.req('POST', `${base}/domains/${domain}/verify`)).status, 422, 'no TXT record');
  assert.equal((await A.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 409, 'unverified domain cannot be enforced');
  const B = await signup(h.base, 'sso-b');
  assert.equal((await B.client.req('GET', base)).status, 404, 'another organization cannot touch it');
});

test('enforced SSO: password login, invitation sign-up and old sessions refused; losing the module keeps enforcement, owners can still unlock', async () => {
  const owner = await memberOn('e2e.test', 'sso-owner');
  const base = `/api/v1/organizations/${owner.orgId}/sso`;
  const domain = `enf-${randomUUID().slice(0, 8)}.example.com`;
  assert.equal((await owner.client.req('PUT', base, { issuer: 'https://id.example.com', clientId: 'c', clientSecret: 's' })).status, 200);
  assert.equal((await owner.client.req('POST', `${base}/domains`, { domain })).status, 201);
  // DNS proof forced in the database: the resolver is not reachable from the test.
  await q(`UPDATE org_domains SET verified_at = now() WHERE organization_id=$1 AND domain=$2`, [owner.orgId, domain]);
  const member = await memberOn(domain, 'sso-member');
  assert.equal((await owner.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 200);
  assert.equal((await member.client.req('GET', '/api/v1/me')).status, 401, 'password session of the domain revoked');
  assert.equal((await owner.client.req('GET', '/api/v1/me')).status, 200, 'the enforcing owner keeps theirs');
  const login = (email: string) => new Client(h.base).req('POST', '/api/v1/auth/login', { email, password: PASSWORD });
  const refused = await login(member.email);
  assert.equal(refused.status, 403);
  assert.equal(refused.json.ssoRequired, true);
  const signup2 = await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: `late-${randomUUID().slice(0, 8)}@${domain}`, password: PASSWORD });
  assert.equal(signup2.status, 403, signup2.text);
  assert.equal(signup2.json.ssoRequired, true);
  const invitee = `new-${randomUUID().slice(0, 8)}@${domain}`;
  assert.equal((await owner.client.req('POST', `/api/v1/organizations/${owner.orgId}/invitations`, { email: invitee, role: 'member' })).status, 201);
  const token = /invitation\/([\w-]+)/.exec([...mails].reverse().find((m) => m.to === invitee)!.text)![1];
  const accept = await new Client(h.base).req('POST', '/api/v1/invitations/accept', { token, password: PASSWORD });
  assert.equal(accept.status, 403, accept.text);
  assert.equal(accept.json.ssoRequired, true);
  assert.equal((await q(`SELECT 1 FROM users WHERE email=$1`, [invitee])).rowCount, 0, 'no password account created');
  // The identity provider is not reachable here: with the module, the SSO login route starts the flow (a redirect), it does not 402.
  assert.equal((await new Client(h.base).req('GET', `/api/v1/auth/sso/login?email=${encodeURIComponent(member.email)}`)).status === 402, false);

  assert.equal((await owner.client.req('GET', base)).json.moduleActive, true);

  // The organization loses the module (licence over, subscription ended): enforcement and SSO sign-in stay, the setup is frozen.
  denied.add(owner.orgId);
  const still = await login(member.email);
  assert.equal(still.status, 403, 'password login stays refused');
  assert.equal(still.json.ssoRequired, true);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: `again-${randomUUID().slice(0, 8)}@${domain}`, password: PASSWORD })).status, 403, 'password sign-up stays refused');
  const sso = await new Client(h.base).req('GET', `/api/v1/auth/sso/login?email=${encodeURIComponent(member.email)}`);
  assert.notEqual(sso.status, 402, 'SSO sign-in is not gated');
  assert.notEqual(sso.status, 404, sso.text);
  const frozen = await owner.client.req('GET', base);
  assert.equal(frozen.status, 200, 'the configuration can be read');
  assert.equal(frozen.json.moduleActive, false);
  assert.equal(frozen.json.connection.clientId, 'c');
  assert.equal(frozen.json.domains.find((d: { domain: string }) => d.domain === domain).ssoEnforced, true);
  const put402 = await owner.client.req('PUT', base, { issuer: 'https://id.example.com', clientId: 'c2' });
  assert.equal(put402.status, 402);
  assert.equal(put402.json.module, 'sso');
  assert.equal((await owner.client.req('POST', `${base}/domains`, { domain: `other-${randomUUID().slice(0, 8)}.example.com` })).status, 402, 'adding a domain is gated');
  assert.equal((await owner.client.req('POST', `${base}/domains/${domain}/verify`)).status, 402, 'verify is gated');
  assert.equal((await owner.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 402, 'switching enforcement on is gated');
  assert.equal((await q(`SELECT client_id FROM sso_connections WHERE organization_id=$1`, [owner.orgId])).rows[0].client_id, 'c', 'nothing changed');
  assert.equal((await login(member.email)).status, 403, 'still enforced after the refused calls');

  // Owners can always unlock their organization: switching enforcement off stays open.
  assert.equal((await owner.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: false })).status, 200, 'enforcement can be switched off');
  assert.equal((await login(member.email)).status, 200, 'password login is back');
  assert.equal((await owner.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 402, 'and cannot be switched back on without the module');

  // The module comes back: setup works again, enforcement can be switched on again.
  denied.delete(owner.orgId);
  assert.equal((await owner.client.req('GET', base)).json.moduleActive, true);
  assert.equal((await owner.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 200);
  assert.equal((await login(member.email)).json.ssoRequired, true);
  // Without the module, removing the connection unlocks too, and never leaves password login locked.
  denied.add(owner.orgId);
  assert.equal((await login(member.email)).json.ssoRequired, true);
  assert.equal((await owner.client.req('DELETE', base)).status, 204);
  assert.equal((await login(member.email)).status, 200);
  denied.delete(owner.orgId);
});

test('the SSO login route: unknown address 404, no address 404, overlong address 404', async () => {
  const c = new Client(h.base);
  assert.equal((await c.req('GET', `/api/v1/auth/sso/login?email=nobody@nowhere-${randomUUID()}.example`)).status, 404);
  assert.equal((await c.req('GET', '/api/v1/auth/sso/login')).status, 404);
  assert.equal((await c.req('GET', `/api/v1/auth/sso/login?email=${'a'.repeat(260)}@x.example`)).status, 404);
});

test('an operator plan with features.sso = false refuses the whole setup even with the module (403), login and removal stay open', async () => {
  const operator = new Client(h.base);
  const r = await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: PASSWORD, organizationName: `op-${randomUUID()}` });
  assert.equal(r.status, 201, r.text);
  await q('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]); // operators must have a verified address
  const A = await signup(h.base, 'plan-off');
  const plan = await operator.req('POST', '/api/v1/operator/plans', { name: `nosso-${randomUUID()}`, limits: { projects: 5 }, features: { sso: false } });
  assert.equal(plan.status, 201, plan.text);
  assert.equal((await operator.req('PATCH', `/api/v1/operator/organizations/${A.orgId}`, { planId: plan.json.id })).status, 200);
  const base = `/api/v1/organizations/${A.orgId}/sso`;
  assert.equal((await A.client.req('PUT', base, { issuer: 'https://id.example.com', clientId: 'c', clientSecret: 's' })).status, 403, 'feature switched off by the plan');
  assert.equal((await A.client.req('POST', `${base}/domains`, { domain: 'plan-off.example.com' })).status, 403, 'domains too');
  assert.equal((await A.client.req('POST', `${base}/domains/plan-off.example.com/verify`)).status, 403, 'verify too');
  assert.equal((await A.client.req('DELETE', base)).status, 204, 'removal stays open');
});
