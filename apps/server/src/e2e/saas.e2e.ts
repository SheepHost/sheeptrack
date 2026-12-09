// SaaS organization features: e-mail verification and sign-up abuse limits (FR-ORG-11), plans (FR-ORG-07), SSO secret at rest (FR-ORG-09),
// support access (FR-ORG-13), session token confusion.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Client, grantModules, start, type Harness } from './harness.js';

// The SSO issuer check resolves the host (SSRF guard): answer id.example.com with a public IP, keep the rest real.
const realLookup = dns.lookup;
(dns as { lookup: unknown }).lookup = (h: string, o: object) => (h === 'id.example.com' ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : (realLookup as (...a: unknown[]) => unknown)(h, o));
syncBuiltinESMExports();

const OPERATOR_EMAIL = `operator-${randomUUID()}@e2e.test`;
process.env.REQUIRE_EMAIL_VERIFICATION = 'true';
process.env.OPERATOR_EMAILS = `${OPERATOR_EMAIL.toUpperCase()}, other-op@e2e.test`;
process.env.SIGNUP_RATE_PER_HOUR = '14';

let h: Harness;
let AuthService: typeof import('../auth/auth.service.js').AuthService;
const mails: { to: string; text: string }[] = [];
const PASSWORD = 'correct horse battery';

before(async () => {
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, _s: string, text: string) => void mails.push({ to, text });
  ({ AuthService } = await import('../auth/auth.service.js'));
});
after(() => h?.close());

const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
/** resend-verification and forgot-password answer before sending: wait for the detached mail before reading it. */
const mailsSent = () => h.app.get(AuthService, { strict: false }).drain();
const tokenFor = (email: string) => {
  const m = [...mails].reverse().find((x) => x.to === email);
  return /token=([\w-]+)/.exec(m?.text ?? '')?.[1] ?? '';
};

/** Sign up and confirm the e-mail address; returns a logged-in client. */
async function verifiedUser(label: string, email = `${label}-${randomUUID()}@e2e.test`) {
  const c = new Client(h.base);
  const s = await c.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `${label}-org-${randomUUID()}` });
  assert.equal(s.status, 201, s.text);
  const v = await c.req('POST', '/api/v1/auth/verify-email', { token: tokenFor(email) });
  assert.equal(v.status, 200, v.text);
  assert.equal(c.cookies.size, 0, 'the link opens no session');
  const l = await c.req('POST', '/api/v1/auth/login', { email, password: PASSWORD });
  assert.equal(l.status, 200, l.text);
  return { client: c, email, userId: l.json.user.id as string, orgId: l.json.currentOrganizationId as string };
}
type U = Awaited<ReturnType<typeof verifiedUser>>;
let opUser: U | undefined;
const getOp = async () => (opUser ??= await verifiedUser('op', OPERATOR_EMAIL));

test('e-mail verification: no session before the link, single-use token, expiry', async () => {
  const c = new Client(h.base);
  const email = `verify-${randomUUID()}@e2e.test`;
  const s = await c.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD });
  assert.equal(s.status, 201);
  assert.equal(s.json.verificationRequired, true);
  assert.equal(c.cookies.size, 0, 'no session cookie');
  assert.equal((await c.req('GET', '/api/v1/me')).status, 401);

  const login = await c.req('POST', '/api/v1/auth/login', { email, password: PASSWORD });
  assert.equal(login.status, 403);
  assert.equal(login.json.emailNotVerified, true);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/verify-email', { token: 'x'.repeat(40) })).status, 404);

  const token = tokenFor(email);
  assert.ok(token);
  const stored = (await q(`SELECT token_hash FROM email_verifications v JOIN users u ON u.id = v.user_id WHERE u.email=$1`, [email])).rows[0].token_hash;
  assert.notEqual(stored, token, 'token stored hashed');
  const verified = await c.req('POST', '/api/v1/auth/verify-email', { token });
  assert.equal(verified.status, 200);
  assert.deepEqual(verified.json, { verified: true });
  assert.equal(c.cookies.size, 0, 'the link opens no session');
  assert.equal((await c.req('GET', '/api/v1/me')).status, 401, 'still signed out after the link');
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/verify-email', { token })).status, 404, 'single use');
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/login', { email, password: PASSWORD })).status, 200);
  const dup = await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: email.toUpperCase(), password: 'another password 123' });
  assert.equal(dup.status, 201, 'no account oracle');
  assert.deepEqual(dup.json, { verificationRequired: true, email });
  assert.match(mails.at(-1)!.text, /already has one/);
  assert.equal(mails.at(-1)!.to, email);

  // Expired link, then a fresh one through "resend".
  const e2 = `expired-${randomUUID()}@e2e.test`;
  await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: e2, password: PASSWORD });
  const t2 = tokenFor(e2);
  await q(`UPDATE email_verifications SET expires_at = now() - interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email=$1)`, [e2]);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/verify-email', { token: t2 })).status, 404);
  const resend = new Client(h.base);
  assert.equal((await resend.req('POST', '/api/v1/auth/resend-verification', { email: e2 })).status, 204);
  assert.equal((await resend.req('POST', '/api/v1/auth/resend-verification', { email: `ghost-${randomUUID()}@e2e.test` })).status, 204, 'no account oracle');
  await mailsSent();
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/verify-email', { token: tokenFor(e2) })).status, 200);
});

test('disposable e-mail addresses are refused at sign-up', async () => {
  const r = await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: `x-${randomUUID()}@mailinator.com`, password: PASSWORD });
  assert.equal(r.status, 400);
});

test('token confusion: an OIDC state token signed with the same secret is not a session', async () => {
  const { JwtService } = await import('@nestjs/jwt');
  const { config } = await import('../config.js');
  const u = await verifiedUser('typ');
  const jwt = new JwtService({ secret: config.jwtSecret });
  const raw = (claims: object) => new Client(h.base).req('GET', '/api/v1/me', undefined, { cookie: `st_session=${jwt.sign(claims, { expiresIn: 60 })}` });
  assert.equal((await raw({ sub: u.userId, typ: 'session' })).status, 200);
  assert.equal((await raw({ sub: u.userId, typ: 'oidc-state', verifier: 'v', state: 's', nonce: 'n' })).status, 401);
  assert.equal((await raw({ sub: u.userId })).status, 401, 'untyped');
  assert.equal((await raw({ sub: 'admin', typ: 'session' })).status, 401, 'sub must be a UUID');
});

test('plans: operator CRUD, limits applied to the organization without restart', async () => {
  const op = await getOp();
  const A = await verifiedUser('plan');
  assert.equal((await A.client.req('GET', '/api/v1/operator/plans')).status, 403, 'not an operator');
  assert.equal((await new Client(h.base).req('GET', '/api/v1/operator/plans')).status, 401);

  assert.equal((await op.client.req('POST', '/api/v1/operator/plans', { name: `bad-${randomUUID()}`, limits: { bogus: 1 } })).status, 400);
  const plan = await op.client.req('POST', '/api/v1/operator/plans', { name: `tiny-${randomUUID()}`, limits: { projects: 1 }, features: { sso: false } });
  assert.equal(plan.status, 201, plan.text);
  await grantModules(h); // the module is available: the plan still switches SSO off
  const set = await op.client.req('PATCH', `/api/v1/operator/organizations/${A.orgId}`, { planId: plan.json.id });
  assert.equal(set.status, 200, set.text);

  const burst = await Promise.all([1, 2, 3].map((i) => A.client.req('POST', '/api/v1/projects', { name: `one-${i}` })));
  assert.deepEqual(burst.map((r) => r.status).sort(), [201, 429, 429], 'concurrent creations cannot overshoot the limit');
  assert.equal((await A.client.req('POST', '/api/v1/projects', { name: 'two' })).status, 429, 'plan limit');
  assert.equal((await op.client.req('DELETE', `/api/v1/operator/plans/${plan.json.id}`)).status, 409, 'plan in use');

  assert.equal((await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/sso`, { issuer: 'https://id.example.com', clientId: 'c', clientSecret: 's' })).status, 403, 'feature switched off by the plan');
  assert.equal((await A.client.req('POST', `/api/v1/organizations/${A.orgId}/sso/domains`, { domain: 'plan-off.example.com' })).status, 403, 'domains too');
  assert.equal((await A.client.req('POST', `/api/v1/organizations/${A.orgId}/sso/domains/plan-off.example.com/verify`)).status, 403, 'verify too');
  await op.client.req('PATCH', `/api/v1/operator/plans/${plan.json.id}`, { limits: { projects: 5 }, features: {} });
  assert.equal((await A.client.req('POST', '/api/v1/projects', { name: 'two' })).status, 201, 'raised limit seen at once');
  const orgs = await op.client.req('GET', '/api/v1/operator/organizations');
  assert.ok(orgs.json.items.some((o: { id: string }) => o.id === A.orgId));
});

test('SSO: client secret encrypted at rest and never returned, domain needs a DNS proof', async () => {
  const { decrypt } = await import('../core/crypto.js');
  const A = await verifiedUser('sso');
  const base = `/api/v1/organizations/${A.orgId}/sso`;
  await grantModules(h); // no licence or Stripe in this suite; the 402 itself is covered by modules.e2e.ts and billing.e2e.ts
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
  // Enforced SSO (DNS proof and connection forced in the DB): password login, invitation sign-up and old sessions all refused.
  await q(`UPDATE org_domains SET verified_at = now() WHERE organization_id=$1 AND domain=$2`, [A.orgId, domain]);
  await q(`UPDATE sso_connections SET enabled = true WHERE organization_id=$1`, [A.orgId]);
  const domainUser = await verifiedUser('sso-member', `member-${randomUUID().slice(0, 8)}@${domain}`);
  assert.equal((await A.client.req('PATCH', `${base}/domains/${domain}`, { ssoEnforced: true })).status, 200);
  assert.equal((await domainUser.client.req('GET', '/api/v1/me')).status, 401, 'password session of the domain revoked');
  assert.equal((await A.client.req('GET', '/api/v1/me')).status, 200, 'the enforcing owner keeps theirs');
  const login = await new Client(h.base).req('POST', '/api/v1/auth/login', { email: domainUser.email, password: PASSWORD });
  assert.equal(login.status, 403);
  assert.equal(login.json.ssoRequired, true);
  const invitee = `new-${randomUUID().slice(0, 8)}@${domain}`;
  assert.equal((await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: invitee, role: 'member' })).status, 201);
  const accept = await new Client(h.base).req('POST', '/api/v1/invitations/accept', { token: /invitation\/([\w-]+)/.exec([...mails].reverse().find((m) => m.to === invitee)!.text)![1], password: PASSWORD });
  assert.equal(accept.status, 403, accept.text);
  assert.equal(accept.json.ssoRequired, true);
  assert.equal((await q(`SELECT 1 FROM users WHERE email=$1`, [invitee])).rowCount, 0, 'no password account created');
  // Member of another organization cannot touch it.
  const B = await verifiedUser('sso-b');
  assert.equal((await B.client.req('GET', base)).status, 404);
});

test('support access flow', async () => {
  const op = new Client(h.base);
  op.cookies = new Map((await getOp()).client.cookies);
  const A: U = await verifiedUser('support');
  const Other: U = await verifiedUser('support-other');
  const imp = (c: Client, o: U) => c.req('POST', '/api/v1/operator/support/impersonate', { organizationId: o.orgId, userId: o.userId });

  assert.equal((await imp(op, A)).status, 403, 'no grant yet');
  assert.equal((await A.client.req('POST', '/api/v1/operator/support/impersonate', { organizationId: A.orgId, userId: A.userId })).status, 403, 'not an operator');
  const grant = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/support-access`, { hours: 2 });
  assert.equal(grant.status, 201, grant.text);

  const session = new Client(h.base);
  session.cookies = new Map(op.cookies);
  const ok = await imp(session, A);
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.json.support?.expiresAt, 'banner data');
  assert.equal(ok.json.user.id, A.userId);
  const me = await session.req('GET', '/api/v1/me');
  assert.equal(me.status, 200);
  assert.ok(me.json.support);
  assert.equal((await A.client.req('GET', '/api/v1/me')).json.support, null, 'the owner sees no banner');

  // Confined to the granting organization and to non-sensitive actions.
  const orgView = await session.req('GET', `/api/v1/organizations/${A.orgId}`);
  assert.equal(orgView.status, 200);
  assert.deepEqual(Object.keys(orgView.json).sort(), ['createdAt', 'deletionScheduledAt', 'id', 'name', 'plan', 'status'], 'no Stripe ids or settings');
  assert.equal((await session.req('GET', `/api/v1/organizations/${Other.orgId}`)).status, 404);
  assert.equal((await session.req('POST', '/api/v1/auth/totp/enroll')).status, 403);
  assert.equal((await session.req('POST', '/api/v1/me/switch-org', { organizationId: Other.orgId })).status, 403);
  assert.equal((await session.req('POST', `/api/v1/organizations/${A.orgId}/deletion`, { graceDays: 0 })).status, 403);
  // Read-only: nothing it creates (project, invitation, role, key, share link) can outlive the grant.
  assert.equal((await session.req('POST', '/api/v1/projects', { name: 'made-by-support' })).status, 403);
  assert.equal((await session.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `x-${randomUUID()}@e2e.test`, role: 'admin' })).status, 403);
  assert.equal((await session.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${A.userId}`, { role: 'admin' })).status, 403);

  const audit = (await q(`SELECT actor, action FROM audit_log WHERE organization_id=$1`, [A.orgId])).rows;
  assert.ok(audit.some((a) => a.action === 'support.grant'));
  assert.ok(audit.some((a) => a.action === 'support.impersonate'));

  // Expiry ends the session at once and blocks a new one.
  await q(`UPDATE support_access_grants SET expires_at = now() - interval '1 minute' WHERE id=$1`, [grant.json.id]);
  assert.equal((await session.req('GET', '/api/v1/me')).status, 401);
  assert.equal((await imp(op, A)).status, 403, 'expired grant');

  // Revocation does the same.
  const g2 = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/support-access`, { hours: 1 });
  const s2 = new Client(h.base);
  s2.cookies = new Map(op.cookies);
  assert.equal((await imp(s2, A)).status, 200);
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/support-access/${g2.json.id}`)).status, 204);
  assert.equal((await s2.req('GET', '/api/v1/me')).status, 401);
});

test('open sign-up is rate limited per IP', async () => {
  const codes: number[] = [];
  for (let i = 0; i < 20; i++) codes.push((await new Client(h.base).req('POST', '/api/v1/auth/signup', { email: `burst-${randomUUID()}@e2e.test`, password: PASSWORD })).status);
  assert.ok(codes.includes(429), codes.join(','));
});
