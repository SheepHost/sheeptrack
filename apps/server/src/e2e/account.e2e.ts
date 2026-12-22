import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Secret, TOTP } from 'otpauth';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
before(async () => { h = await start(); });
after(() => h?.close());

const PASSWORD = 'correct horse battery';
type U = Awaited<ReturnType<typeof signup>>;
const API = '/api/v1';
const join = (u: U, orgId: string, role: string) => h.owner.query('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [u.userId, orgId, role]);
const rows = async (sql: string, args: unknown[]) => (await h.owner.query(sql, args)).rows;
const audit = async (u: U, orgId = u.orgId) => (await u.client.req('GET', `${API}/organizations/${orgId}/audit`)).json as Array<{ action: string; actor: string; target: string; metadata: Record<string, unknown> }>;
const totpOf = async (u: U) => {
  const enroll = await u.client.req('POST', `${API}/auth/totp/enroll`);
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  assert.equal((await u.client.req('POST', `${API}/auth/totp/verify`, { code: totp.generate() })).status, 200);
  return (step: number) => totp.generate({ timestamp: Date.now() + step * 30_000 });
};

test('leave: any role can, the last owner cannot, rights tied to the membership end with it', async () => {
  const owner = await signup(h.base, 'leave-owner');
  const viewer = await signup(h.base, 'leave-viewer');
  await join(viewer, owner.orgId, 'viewer');
  const project = await owner.client.req('POST', `${API}/projects`, { name: 'p' });
  assert.equal(project.status, 201, project.text);
  await viewer.client.req('POST', `${API}/me/switch-org`, { organizationId: owner.orgId });
  await h.owner.query(`INSERT INTO api_keys (project_id, organization_id, name, key_hash, prefix, scopes, created_by) VALUES ($1, $2, 'k', $3, 'sk_x', '{read}', $4)`, [project.json.id, owner.orgId, `hash-${viewer.userId}`, viewer.userId]);

  assert.equal((await new Client(h.base).req('POST', `${API}/organizations/${owner.orgId}/leave`)).status, 401, 'signed out');
  const stranger = await signup(h.base, 'leave-stranger');
  assert.equal((await stranger.client.req('POST', `${API}/organizations/${owner.orgId}/leave`)).status, 404, 'not a member: nothing to leave');

  const left = await viewer.client.req('POST', `${API}/organizations/${owner.orgId}/leave`);
  assert.equal(left.status, 204, left.text);
  assert.equal((await rows('SELECT 1 FROM memberships WHERE user_id = $1 AND organization_id = $2', [viewer.userId, owner.orgId])).length, 0);
  assert.equal((await rows('SELECT revoked_at FROM api_keys WHERE created_by = $1', [viewer.userId]))[0].revoked_at !== null, true, 'their API key stops working');
  assert.equal((await viewer.client.req('GET', `${API}/organizations/${owner.orgId}`)).status, 404, 'no access any more');
  const me = (await viewer.client.req('GET', `${API}/me`)).json;
  assert.equal(me.currentOrganizationId, viewer.orgId, 'the session moved to an organization the user still belongs to');
  assert.equal((await viewer.client.req('POST', `${API}/organizations/${owner.orgId}/leave`)).status, 404, 'a second leave is a plain 404');
  const entry = (await audit(owner)).find((a) => a.action === 'member.leave');
  assert.deepEqual([entry?.actor, entry?.target, entry?.metadata], [`user:${viewer.userId}`, viewer.userId, { revokedApiKeys: 1 }]);

  // The only owner cannot leave, even when other members stay.
  await join(viewer, owner.orgId, 'admin');
  const sole = await owner.client.req('POST', `${API}/organizations/${owner.orgId}/leave`);
  assert.equal(sole.status, 409, sole.text);
  assert.equal((await rows('SELECT 1 FROM memberships WHERE user_id = $1 AND organization_id = $2', [owner.userId, owner.orgId])).length, 1);
  // With a second owner, the first can.
  await h.owner.query("UPDATE memberships SET role = 'owner' WHERE user_id = $1 AND organization_id = $2", [viewer.userId, owner.orgId]);
  assert.equal((await owner.client.req('POST', `${API}/organizations/${owner.orgId}/leave`)).status, 204);
  assert.equal((await rows('SELECT count(*)::int AS n FROM memberships WHERE organization_id = $1 AND role = $2', [owner.orgId, 'owner']))[0].n, 1);
});

test('leave: two owners leaving at the same time, one of them stays', async () => {
  const a = await signup(h.base, 'leave-race-a');
  const b = await signup(h.base, 'leave-race-b');
  await join(b, a.orgId, 'owner');
  for (let i = 0; i < 5; i++) {
    const [ra, rb] = await Promise.all([a.client.req('POST', `${API}/organizations/${a.orgId}/leave`), b.client.req('POST', `${API}/organizations/${a.orgId}/leave`)]);
    assert.deepEqual([ra.status, rb.status].sort(), [204, 409], `round ${i}: ${ra.text} ${rb.text}`);
    assert.equal((await rows('SELECT count(*)::int AS n FROM memberships WHERE organization_id = $1 AND role = $2', [a.orgId, 'owner']))[0].n, 1);
    const [gone] = ra.status === 204 ? [a] : [b];
    await join(gone, a.orgId, 'owner'); // back for the next round
  }
});

test('delete account: re-authentication, last owner, audit, sessions and rows', async () => {
  const u = await signup(h.base, 'del');
  const shared = await signup(h.base, 'del-shared');
  await join(u, shared.orgId, 'member');
  const del = (c: Client, body: unknown = {}) => c.req('POST', `${API}/auth/delete-account`, body);

  assert.equal((await del(new Client(h.base), { password: PASSWORD })).status, 401, 'signed out');
  assert.equal((await del(u.client, {})).status, 401, 'no password');
  assert.equal((await del(u.client, { password: 'not the password' })).status, 401, 'wrong password');
  assert.equal((await del(u.client, { password: PASSWORD, extra: 1 })).status, 400, 'unknown fields are refused');
  assert.equal((await rows('SELECT 1 FROM users WHERE id = $1', [u.userId])).length, 1, 'still there');

  // Sole owner and sole member of the signup organization: refused until the deletion of that organization is asked for.
  const refused = await del(u.client, { password: PASSWORD });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.json.code, 'last_owner');
  assert.deepEqual(refused.json.organizations.map((o: { id: string; soleMember: boolean }) => [o.id, o.soleMember]), [[u.orgId, true]]);
  assert.equal((await rows('SELECT 1 FROM users WHERE id = $1', [u.userId])).length, 1);

  // An organization shared with others: ownership has to change hands first, whatever the flag says.
  await join(shared, u.orgId, 'member');
  const withOthers = await del(u.client, { password: PASSWORD, deleteOwnedOrganizations: true });
  assert.equal(withOthers.status, 409);
  assert.deepEqual(withOthers.json.organizations.map((o: { soleMember: boolean }) => o.soleMember), [false]);
  await h.owner.query("UPDATE memberships SET role = 'owner' WHERE user_id = $1 AND organization_id = $2", [shared.userId, u.orgId]);

  const other = new Client(h.base);
  other.cookies = new Map(u.client.cookies);
  const ok = await del(u.client, { password: PASSWORD });
  assert.equal(ok.status, 204, ok.text);
  assert.equal((await rows('SELECT 1 FROM users WHERE id = $1', [u.userId])).length, 0);
  assert.equal((await rows('SELECT 1 FROM memberships WHERE user_id = $1', [u.userId])).length, 0);
  assert.equal((await u.client.req('GET', `${API}/me`)).status, 401, 'the session cookie was cleared');
  assert.equal((await other.req('GET', `${API}/me`)).status, 401, 'a copied cookie is dead');
  assert.equal((await new Client(h.base).req('POST', `${API}/auth/login`, { email: u.email, password: PASSWORD })).status, 401);
  for (const orgId of [u.orgId, shared.orgId]) {
    const e = (await audit(shared, orgId)).find((a) => a.action === 'user.delete');
    assert.deepEqual([e?.actor, e?.target], [`user:${u.userId}`, u.userId], `audit in ${orgId}`);
    assert.equal(JSON.stringify(e).includes(u.email), false, 'the audit holds no e-mail address');
  }
  assert.equal((await rows('SELECT 1 FROM organizations WHERE id = $1', [u.orgId])).length, 1, 'the organization stays, with its other owner');
});

test('delete account: a sole-member organization goes with it on request (grace period), unless a subscription renews', async () => {
  const u = await signup(h.base, 'del-solo');
  const paid = await signup(h.base, 'del-paid');
  await h.owner.query("UPDATE organizations SET stripe_subscription_id = $2, billing_status = 'active', cancel_at_period_end = false WHERE id = $1", [paid.orgId, `sub_${paid.orgId}`]); // unique per run: the e2e database is reused
  const blocked = await paid.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD, deleteOwnedOrganizations: true });
  assert.equal(blocked.status, 409, blocked.text);
  assert.equal(blocked.json.organizations[0].subscriptionActive, true);
  assert.equal((await rows('SELECT deletion_scheduled_at FROM organizations WHERE id = $1', [paid.orgId]))[0].deletion_scheduled_at, null, 'nothing was scheduled by the refused call');

  assert.equal((await u.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD, deleteOwnedOrganizations: 'yes' })).status, 400);
  const ok = await u.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD, deleteOwnedOrganizations: true });
  assert.equal(ok.status, 204, ok.text);
  const [org] = await rows('SELECT deletion_requested_at, deletion_scheduled_at FROM organizations WHERE id = $1', [u.orgId]);
  assert.ok(org.deletion_scheduled_at > org.deletion_requested_at, 'scheduled after a grace period');
  const actions = (await rows('SELECT action FROM audit_log WHERE organization_id = $1 ORDER BY ts', [u.orgId])).map((r) => r.action);
  assert.ok(actions.includes('organization.deletion.request') && actions.includes('user.delete'), actions.join());

  // An organization already scheduled for deletion does not hold the account back.
  const v = await signup(h.base, 'del-sched');
  await h.owner.query("UPDATE organizations SET deletion_requested_at = now(), deletion_scheduled_at = now() + interval '3 days' WHERE id = $1", [v.orgId]);
  assert.equal((await v.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD })).status, 204);
});

test('delete account: two-factor code needed, a refusal does not burn it; SSO-only account confirms with its e-mail', async () => {
  const u = await signup(h.base, 'del-totp');
  await h.owner.query("UPDATE organizations SET deletion_scheduled_at = now() + interval '3 days', deletion_requested_at = now() WHERE id = $1", [u.orgId]);
  const code = await totpOf(u);
  const del = (body: unknown) => u.client.req('POST', `${API}/auth/delete-account`, body);
  const noCode = await del({ password: PASSWORD });
  assert.equal(noCode.status, 401);
  assert.equal(noCode.json.totpRequired, true);
  assert.equal((await del({ password: PASSWORD, code: '000000' })).status, 401, 'wrong code');
  assert.equal((await rows('SELECT 1 FROM users WHERE id = $1', [u.userId])).length, 1);
  // A blocking organization answers 409 before the one-time code is spent.
  const shared = await signup(h.base, 'del-totp-shared');
  await join(shared, u.orgId, 'member');
  await h.owner.query("UPDATE organizations SET deletion_scheduled_at = NULL, deletion_requested_at = NULL WHERE id = $1", [u.orgId]);
  const next = code(1);
  assert.equal((await del({ password: PASSWORD, code: next })).status, 409);
  await h.owner.query("UPDATE memberships SET role = 'owner' WHERE user_id = $1 AND organization_id = $2", [shared.userId, u.orgId]);
  assert.equal((await del({ password: PASSWORD, code: next })).status, 204, 'the same code still works');

  const sso = await signup(h.base, 'del-sso');
  await h.owner.query("UPDATE users SET password_hash = NULL WHERE id = $1", [sso.userId]);
  await h.owner.query("UPDATE organizations SET deletion_scheduled_at = now() + interval '3 days', deletion_requested_at = now() WHERE id = $1", [sso.orgId]);
  assert.equal((await sso.client.req('POST', `${API}/auth/delete-account`, { email: 'someone@else.test' })).status, 401);
  assert.equal((await sso.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD })).status, 401, 'no password to check');
  assert.equal((await sso.client.req('POST', `${API}/auth/delete-account`, { email: sso.email.toUpperCase() })).status, 204);
});

test('delete account: throttled after repeated wrong passwords, and two owners deleting together leave one', async () => {
  const guess = await signup(h.base, 'del-guess');
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await guess.client.req('POST', `${API}/auth/delete-account`, { password: `wrong-${i}` })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429, 429]);
  assert.equal((await rows('SELECT 1 FROM users WHERE id = $1', [guess.userId])).length, 1);

  const a = await signup(h.base, 'del-race-a');
  const b = await signup(h.base, 'del-race-b');
  for (const u of [a, b]) await h.owner.query("UPDATE organizations SET deletion_scheduled_at = now() + interval '3 days', deletion_requested_at = now() WHERE id = $1", [u.orgId]);
  const shared = await signup(h.base, 'del-race-shared');
  await join(a, shared.orgId, 'owner');
  await join(b, shared.orgId, 'owner');
  await h.owner.query('DELETE FROM memberships WHERE user_id = $1 AND organization_id = $2', [shared.userId, shared.orgId]);
  const [ra, rb] = await Promise.all([a, b].map((u) => u.client.req('POST', `${API}/auth/delete-account`, { password: PASSWORD })));
  assert.deepEqual([ra.status, rb.status].sort(), [204, 409], `${ra.text} ${rb.text}`);
  assert.equal((await rows('SELECT count(*)::int AS n FROM memberships WHERE organization_id = $1 AND role = $2', [shared.orgId, 'owner']))[0].n, 1);
});

test('change password: the current one is needed, other sessions, reset links and the old password end, this session goes on', async () => {
  const u = await signup(h.base, 'chpw');
  const NEXT = 'another long password';
  const change = (c: Client, body: unknown) => c.req('POST', `${API}/auth/change-password`, body);
  const login = async (password: string) => { const c = new Client(h.base); return { c, r: await c.req('POST', `${API}/auth/login`, { email: u.email, password }) }; };
  const other = (await login(PASSWORD)).c;
  assert.equal((await other.req('GET', `${API}/me`)).status, 200);
  await h.owner.query("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [u.userId, `chpw-${u.userId}`]);

  assert.equal((await change(new Client(h.base), { currentPassword: PASSWORD, password: NEXT })).status, 401, 'signed out');
  assert.equal((await change(u.client, { currentPassword: PASSWORD, password: 'short' })).status, 400);
  assert.equal((await change(u.client, { currentPassword: 'not the password', password: NEXT })).status, 401);
  const same = await change(u.client, { currentPassword: PASSWORD, password: PASSWORD });
  assert.deepEqual([same.status, same.json.code], [400, 'same_password']);
  assert.equal((await other.req('GET', `${API}/me`)).status, 200, 'a refusal ends no session');

  const ok = await change(u.client, { currentPassword: PASSWORD, password: NEXT });
  assert.equal(ok.status, 204, ok.text);
  const me = await u.client.req('GET', `${API}/me`);
  assert.deepEqual([me.status, me.json.currentOrganizationId], [200, u.orgId], 'this session goes on, in the same organization');
  assert.equal((await other.req('GET', `${API}/me`)).status, 401, 'the other session ended');
  assert.equal((await rows('SELECT 1 FROM password_resets WHERE user_id = $1 AND used_at IS NULL', [u.userId])).length, 0);
  assert.equal((await login(PASSWORD)).r.status, 401);
  assert.equal((await login(NEXT)).r.status, 200);
  assert.ok((await audit(u)).some((a) => a.action === 'user.password_change' && a.target === u.userId));

  // Two changes at once from the same password: one wins, the other is refused instead of overwriting it.
  const [a, b] = await Promise.all(['first of two changes', 'second of two changes'].map((password) => change(u.client, { currentPassword: NEXT, password })));
  assert.deepEqual([a.status, b.status].sort(), [204, 401]);
});

test('change password: an account without a password gets 409, guesses are throttled', async () => {
  const sso = await signup(h.base, 'chpw-sso');
  await h.owner.query('UPDATE users SET password_hash = NULL WHERE id = $1', [sso.userId]);
  const r = await sso.client.req('POST', `${API}/auth/change-password`, { currentPassword: PASSWORD, password: 'another long password' });
  assert.deepEqual([r.status, r.json.code], [409, 'no_password']);
  const u = await signup(h.base, 'chpw-guess');
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await u.client.req('POST', `${API}/auth/change-password`, { currentPassword: `wrong-${i}`, password: 'another long password' })).status);
  assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
});
