import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Secret, TOTP } from 'otpauth';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
before(async () => { h = await start(); });
after(() => h?.close());

test('login, TOTP enrollment then required at login, logout', async () => {
  const u = await signup(h.base, 'totp');
  const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  assert.equal(enroll.status, 201, enroll.text);
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/verify', { code: '000000' })).status, 401);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp.generate() })).status, 200);

  const c = new Client(h.base);
  const pw = { email: u.email, password: 'correct horse battery' };
  const r1 = await c.req('POST', '/api/v1/auth/login', pw);
  assert.equal(r1.status, 401);
  assert.equal(r1.json.totpRequired, true);
  const r2 = await c.req('POST', '/api/v1/auth/login', { ...pw, totp: totp.generate() });
  assert.equal(r2.status, 200, r2.text);
  assert.equal((await c.req('GET', '/api/v1/me')).json.user.email, u.email);
  assert.equal((await c.req('POST', '/api/v1/auth/logout')).status, 204);
  assert.equal((await c.req('GET', '/api/v1/me')).status, 401);
});

test('login attempts are throttled per e-mail (429 + Retry-After)', async () => {
  const c = new Client(h.base);
  let last;
  for (let i = 0; i < 12; i++) last = await c.req('POST', '/api/v1/auth/login', { email: 'nobody-throttle@e2e.test', password: 'wrong password!' });
  assert.equal(last!.status, 429);
  assert.ok(Number(last!.headers.get('retry-after')) > 0);
});

test('invitation: single use, joins the organization with the invited role', async () => {
  const owner = await signup(h.base, 'inviter');
  const inv = await owner.client.req('POST', `/api/v1/organizations/${owner.orgId}/invitations`, { email: `guest-${Date.now()}@e2e.test`, role: 'viewer' });
  assert.equal(inv.status, 201);
  // The token only travels by e-mail (logged when SMTP_URL is empty): read it back the way the link would carry it.
  const { randomToken, sha256 } = await import('../core/crypto.js');
  const token = randomToken();
  await h.owner.query('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);

  const guest = new Client(h.base);
  const acc = await guest.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' });
  assert.equal(acc.status, 200, acc.text);
  assert.equal(acc.json.currentOrganizationId, owner.orgId);
  assert.equal(acc.json.organizations[0].role, 'viewer');
  assert.equal((await new Client(h.base).req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' })).status, 404);
  // viewer cannot create projects, can list them
  assert.equal((await guest.req('POST', '/api/v1/projects', { name: 'nope' })).status, 403);
  assert.equal((await guest.req('GET', '/api/v1/projects')).status, 200);
  // audit trail
  const audit = await owner.client.req('GET', `/api/v1/organizations/${owner.orgId}/audit`);
  assert.ok(audit.json.some((a: { action: string }) => a.action === 'invitation.accept'));
});

test('usage counters are flushed to org_usage', async () => {
  const u = await signup(h.base, 'usage');
  const p = (await u.client.req('POST', '/api/v1/projects', { name: 'u' })).json;
  const { uuid7 } = await import('./harness.js');
  const r = await new Client(h.base).req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: '', batch: [{ id: uuid7(), event: 'x', ts: new Date().toISOString(), distinct_id: 'a' }] });
  assert.equal(r.status, 202);
  const { UsageService } = await import('../core/usage.service.js');
  await h.app.get(UsageService).flush();
  const row = (await h.owner.query(`SELECT value FROM org_usage WHERE organization_id = $1 AND metric = 'events'`, [u.orgId])).rows[0];
  assert.equal(Number(row.value), 1);
  assert.equal((await u.client.req('GET', `/api/v1/organizations/${u.orgId}/usage`)).json.usage.events, 1);
});
