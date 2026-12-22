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
// Hosted offer on (Stripe keys set, multi tenancy from the harness): without it the seat check does nothing. Nothing here calls Stripe
// (the subscription is written straight into the organization row), so the API base points at a closed port.
process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_e2e';
process.env.STRIPE_API_BASE = 'http://127.0.0.1:9';
// Each client below comes from its own address (X-Forwarded-For), so the 10-per-minute throttle of the SSO login route never mixes them up.
process.env.TRUST_PROXY = 'loopback';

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
  // The identity provider is out of reach (https, public hosts only): the code exchange is replaced, everything else is real
  // (state cookie, domain check, membership, seat check, session). `as=<address>` in the callback URL says who signed in at the provider.
  const { OidcService } = await import('@sheeptrack/server/auth/oidc.service.js');
  const oidc = h.app.get(OidcService, { strict: false });
  oidc.start = async () => ({ url: 'https://id.example.com/authorize', checks: { verifier: 'v', state: 's', nonce: 'n' } });
  oidc.finish = async (url: URL) => {
    const email = url.searchParams.get('as') ?? '';
    return { issuer: 'https://id.example.com', subject: `subject-${email}`, email, emailVerified: true, name: email.split('@')[0] };
  };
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
  assert.equal((await new Client(h.base).req('GET', '/api/v1/auth/config')).json.orgSsoEnabled, true, 'the login page offers SSO before anything is enforced');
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

test('the SSO login route: an unknown, missing or overlong address goes back to the login page with a code', async () => {
  const c = new Client(h.base);
  for (const query of [`?email=nobody@nowhere-${randomUUID()}.example`, '', `?email=${'a'.repeat(260)}@x.example`]) {
    const r = await c.req('GET', `/api/v1/auth/sso/login${query}`);
    assert.equal(r.status, 302, r.text);
    assert.equal(r.headers.get('location'), '/login?sso=no_org_sso');
  }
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

// ---------------------------------------------------------------------------------------------------------------------
// Seat check on the first SSO sign-in (EntitlementsService.withSeat): an Enterprise organization pays per seat, a member that signs
// in through the identity provider for the first time takes one. Members and open invitations count. The provider is replaced above.
// ---------------------------------------------------------------------------------------------------------------------

let nextAddress = 1;
/** A client with its own source address: the SSO login route is throttled per address. */
const fromNewAddress = () => new Client(h.base, { 'x-forwarded-for': `192.0.2.${nextAddress++}` });
const enc = encodeURIComponent;
const memberCount = async (orgId: string) => (await q('SELECT count(*)::int AS n FROM memberships WHERE organization_id=$1', [orgId])).rows[0].n as number;
const membershipOf = async (orgId: string, email: string) => (await q(
  `SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.organization_id=$1 AND u.email=$2`, [orgId, email.toLowerCase()])).rows[0]?.role as string | undefined;
const loginAudits = async (orgId: string, email: string) => (await q(
  `SELECT count(*)::int AS n FROM audit_log a JOIN users u ON a.target = u.id::text WHERE a.organization_id=$1 AND a.action='sso.login' AND u.email=$2`, [orgId, email.toLowerCase()])).rows[0].n as number;

type Subscription = { plan: 'enterprise'; seats: number } | { plan: 'premium' } | null;
/** An organization with a working SSO connection and a verified domain, owned by someone with a password, on the given subscription. */
async function ssoOrg(label: string, subscription: Subscription) {
  const owner = await memberOn('e2e.test', `${label}-owner`);
  const base = `/api/v1/organizations/${owner.orgId}/sso`;
  const domain = `${label}-${randomUUID().slice(0, 8)}.example.com`;
  assert.equal((await owner.client.req('PUT', base, { issuer: 'https://id.example.com', clientId: 'c', clientSecret: 's' })).status, 200);
  assert.equal((await owner.client.req('POST', `${base}/domains`, { domain })).status, 201);
  await q(`UPDATE org_domains SET verified_at = now() WHERE organization_id=$1 AND domain=$2`, [owner.orgId, domain]);
  if (subscription) await q(`UPDATE organizations SET billing_status='active', billing_plan=$2, billing_seats=$3 WHERE id=$1`, [owner.orgId, subscription.plan, 'seats' in subscription ? subscription.seats : 0]);
  return { owner, orgId: owner.orgId, domain, newcomer: () => `${label}-${randomUUID().slice(0, 8)}@${domain}` };
}
const setSeats = (orgId: string, seats: number) => q(`UPDATE organizations SET billing_seats=$2 WHERE id=$1`, [orgId, seats]);

/** The first leg: the user types the address, the server sends them to the provider and keeps the state in a cookie. */
async function startSso(email: string, client = fromNewAddress()) {
  const r = await client.req('GET', `/api/v1/auth/sso/login?email=${enc(email)}`);
  assert.equal(r.status, 302, r.text);
  return client;
}
/** The way back from the provider. */
const comeBack = (client: Client, email: string) => client.req('GET', `/api/v1/auth/sso/callback?code=abc&as=${enc(email)}`);
const signInWithSso = async (email: string) => comeBack(await startSso(email), email);

test('seat check, first SSO sign-in: a free seat lets a new user join, a full organization refuses them with a readable reason and no membership', async () => {
  const org = await ssoOrg('seats', { plan: 'enterprise', seats: 3 });
  await memberOn('e2e.test', 'seats-colleague').then((m) => q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [m.userId, org.orgId]));
  assert.equal(await memberCount(org.orgId), 2, 'the owner and a colleague: 2 of 3 seats');

  // One seat left: the newcomer joins, as a member, with a session, and takes the last seat.
  const joiner = org.newcomer();
  const client = await startSso(joiner);
  const ok = await comeBack(client, joiner);
  assert.equal(ok.status, 302, ok.text);
  assert.equal(ok.headers.get('location'), '/');
  assert.equal(await membershipOf(org.orgId, joiner), 'member');
  assert.equal(await memberCount(org.orgId), 3, 'all seats taken');
  assert.equal((await client.req('GET', '/api/v1/me')).status, 200, 'signed in');
  assert.equal(await loginAudits(org.orgId, joiner), 1);

  // No seat left: the next newcomer is sent back to the login page with the reason, gets no session and no membership.
  const late = org.newcomer();
  const lateClient = await startSso(late);
  const refused = await comeBack(lateClient, late);
  assert.equal(refused.status, 302, refused.text);
  assert.equal(refused.headers.get('location'), '/login?sso=seats_exhausted');
  assert.equal(await membershipOf(org.orgId, late), undefined, 'no membership');
  assert.equal(await memberCount(org.orgId), 3);
  assert.equal((await lateClient.req('GET', '/api/v1/me')).status, 401, 'no session');
  assert.equal(await loginAudits(org.orgId, late), 0, 'no sign-in recorded');
  // The account itself was created before the seat check: it holds nothing (no organization, no session) and is reused on the next try.
  assert.equal((await q('SELECT count(*)::int AS n FROM users WHERE email=$1', [late])).rows[0].n, 1);
  assert.equal((await q('SELECT count(*)::int AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email=$1', [late])).rows[0].n, 0);
  assert.equal((await comeBack(await startSso(late), late)).headers.get('location'), '/login?sso=seats_exhausted', 'still refused on a second try');

  // A member already in the organization signs in again with every seat taken, and keeps the role they have.
  await q(`UPDATE memberships SET role='admin' FROM users u WHERE u.id = memberships.user_id AND memberships.organization_id=$1 AND u.email=$2`, [org.orgId, joiner]);
  const again = await signInWithSso(joiner);
  assert.equal(again.status, 302, again.text);
  assert.equal(again.headers.get('location'), '/');
  assert.equal(await membershipOf(org.orgId, joiner), 'admin', 'role untouched');
  assert.equal(await memberCount(org.orgId), 3);

  // The owner raises the seats: the refused user signs in on their next try, with the same account.
  await setSeats(org.orgId, 4);
  const retry = await signInWithSso(late);
  assert.equal(retry.headers.get('location'), '/');
  assert.equal(await membershipOf(org.orgId, late), 'member');
  assert.equal(await memberCount(org.orgId), 4);
  assert.equal((await q('SELECT count(*)::int AS n FROM users WHERE email=$1', [late])).rows[0].n, 1, 'same account');
});

test('organization SSO comes back to the page that asked for it (this site only), and a refusal keeps it', async () => {
  const org = await ssoOrg('back', null);
  const trip = async (redirect: string, as: string) => {
    const client = fromNewAddress();
    const out = await client.req('GET', `/api/v1/auth/sso/login?email=${enc(as)}&redirect=${enc(redirect)}`);
    assert.equal(out.status, 302, out.text);
    return client;
  };
  const email = org.newcomer();
  assert.equal((await comeBack(await trip('/invitation/tok', email), email)).headers.get('location'), '/invitation/tok');
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example']) assert.equal((await comeBack(await trip(bad, email), email)).headers.get('location'), '/', bad);
  // The provider answers for an address outside the verified domain.
  assert.equal((await comeBack(await trip('/flags', email), 'someone@elsewhere.example')).headers.get('location'), '/login?sso=unverified_domain&redirect=%2Fflags');
  assert.equal((await comeBack(fromNewAddress(), email)).headers.get('location'), '/login?sso=expired', 'no state cookie');
});

test('seat check, first SSO sign-in: a pending invitation holds its seat, and gives it back when it is revoked', async () => {
  const org = await ssoOrg('seatinv', { plan: 'enterprise', seats: 3 });
  await memberOn('e2e.test', 'seatinv-colleague').then((m) => q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [m.userId, org.orgId]));
  const inv = await org.owner.client.req('POST', `/api/v1/organizations/${org.orgId}/invitations`, { email: `invited-${randomUUID().slice(0, 8)}@e2e.test`, role: 'member' });
  assert.equal(inv.status, 201, inv.text); // 2 members + 1 invitation = 3 of 3
  const blocked = org.newcomer();
  assert.equal((await signInWithSso(blocked)).headers.get('location'), '/login?sso=seats_exhausted');
  assert.equal(await membershipOf(org.orgId, blocked), undefined);
  await q(`DELETE FROM invitations WHERE organization_id=$1`, [org.orgId]);
  assert.equal((await signInWithSso(blocked)).headers.get('location'), '/');
  assert.equal(await membershipOf(org.orgId, blocked), 'member');
  assert.equal(await memberCount(org.orgId), 3);
});

test('seat check, first SSO sign-in: only an Enterprise seat cap refuses (Premium, no subscription and an empty cap do not)', async () => {
  for (const [label, subscription] of [['seatprem', { plan: 'premium' }], ['seatfree', null], ['seatzero', { plan: 'enterprise', seats: 0 }]] as [string, Subscription][]) {
    const org = await ssoOrg(label, subscription);
    for (let i = 0; i < 4; i++) await memberOn('e2e.test', `${label}-extra`).then((m) => q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [m.userId, org.orgId]));
    const email = org.newcomer();
    assert.equal((await signInWithSso(email)).headers.get('location'), '/', label);
    assert.equal(await membershipOf(org.orgId, email), 'member', label);
    assert.equal(await memberCount(org.orgId), 6, label);
  }
});

test('seat check, first SSO sign-in: four newcomers racing for the last seat, exactly one joins', async () => {
  const org = await ssoOrg('seatrace', { plan: 'enterprise', seats: 3 });
  await memberOn('e2e.test', 'seatrace-colleague').then((m) => q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [m.userId, org.orgId]));
  const emails = [1, 2, 3, 4].map(() => org.newcomer());
  const clients = await Promise.all(emails.map((e) => startSso(e)));
  // The billing lock of the organization is held elsewhere: every callback gets as far as the seat check and waits there, so the four
  // really are in flight together instead of running one after the other by chance.
  const Pg = h.owner.constructor as new (c: { connectionString?: string }) => typeof h.owner;
  const holder = new Pg({ connectionString: process.env.DATABASE_MIGRATE_URL });
  await holder.connect();
  let answers: Awaited<ReturnType<typeof comeBack>>[];
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sheeptrack.billing.${org.orgId}`]);
    let settled = 0;
    const flights = emails.map((e, i) => comeBack(clients[i], e).then((r) => { settled++; return r; }));
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(settled, 0, 'all four wait for the billing lock');
    assert.equal(await memberCount(org.orgId), 2, 'nobody joined while the lock is held');
    await holder.query('COMMIT');
    answers = await Promise.all(flights);
  } finally { await holder.end(); }
  const joined = answers.filter((r) => r.headers.get('location') === '/');
  const refused = answers.filter((r) => r.headers.get('location') === '/login?sso=seats_exhausted');
  assert.equal(joined.length, 1, answers.map((r) => `${r.status} ${r.headers.get('location')}`).join(' | '));
  assert.equal(refused.length, 3);
  assert.equal(await memberCount(org.orgId), 3, 'never above the seats');
  const members: (string | undefined)[] = [];
  for (const e of emails) members.push(await membershipOf(org.orgId, e)); // one at a time: the test connection runs one query at once
  assert.equal(members.filter(Boolean).length, 1);
});
