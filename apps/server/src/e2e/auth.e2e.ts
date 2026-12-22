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
  const next = totp.generate({ timestamp: Date.now() + 30_000 }); // the current step was used by /verify
  const r2 = await c.req('POST', '/api/v1/auth/login', { ...pw, totp: next });
  assert.equal(r2.status, 200, r2.text);
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/login', { ...pw, totp: next })).status, 401, 'TOTP code replayed');
  assert.equal((await c.req('GET', '/api/v1/me')).json.user.email, u.email);
  assert.equal((await u.client.req('GET', '/api/v1/me')).status, 200, '/verify re-issued the enrolling session');
  const stolen = new Client(h.base);
  stolen.cookies = new Map(c.cookies);
  assert.equal((await c.req('POST', '/api/v1/auth/logout')).status, 204);
  assert.equal((await c.req('GET', '/api/v1/me')).status, 401);
  assert.equal((await stolen.req('GET', '/api/v1/me')).status, 401, 'a copied cookie dies with the logout');
  assert.equal((await u.client.req('GET', '/api/v1/me')).status, 401, 'logout ends every session of the user');
});

test('TOTP disable: needs a session and a valid code, clears the secret, audits, stays 409 when off', async () => {
  const u = await signup(h.base, 'totp-off');
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/totp/disable', { code: '123456' })).status, 401);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/disable', { code: '123456' })).status, 409, 'not enabled yet');
  const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
  const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp.generate() })).status, 200);
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/disable', { code: '000000' })).status, 401);
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.totpEnabled, true);
  const other = new Client(h.base);
  other.cookies = new Map(u.client.cookies);
  const ok = await u.client.req('POST', '/api/v1/auth/totp/disable', { code: totp.generate({ timestamp: Date.now() + 30_000 }) });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { totpEnabled: false });
  assert.equal((await u.client.req('GET', '/api/v1/me')).json.user.totpEnabled, false);
  assert.equal((await other.req('GET', '/api/v1/me')).status, 401, 'other sessions revoked');
  assert.equal((await new Client(h.base).req('POST', '/api/v1/auth/login', { email: u.email, password: 'correct horse battery' })).status, 200, 'no TOTP asked any more');
  const audit = await u.client.req('GET', `/api/v1/organizations/${u.orgId}/audit`);
  assert.ok(audit.json.some((a: { action: string }) => a.action === 'user.totp_disable'));
  assert.equal((await u.client.req('POST', '/api/v1/auth/totp/disable', { code: totp.generate() })).status, 409);
});

test('invitation resend: new token and expiry, old link dead, roles and throttle enforced', async () => {
  const { MailerService } = await import('../core/mailer.service.js');
  const mailer = h.app.get(MailerService);
  const sent: string[] = [];
  const orig = mailer.send.bind(mailer);
  mailer.send = async (to, subject, text) => { sent.push(text); return orig(to, subject, text); };
  try {
    const owner = await signup(h.base, 'resender');
    const base = `/api/v1/organizations/${owner.orgId}/invitations`;
    const inv = (await owner.client.req('POST', base, { email: `resend-${Date.now()}@e2e.test`, role: 'member' })).json;
    const tokenOf = (text: string) => /\/invitation\/([^\s]+)/.exec(text)![1];
    assert.ok(sent[0].includes('/invitation/'), sent[0]);
    const oldToken = tokenOf(sent[0]);
    await h.owner.query(`UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id = $1`, [inv.id]);

    const r = await owner.client.req('POST', `${base}/${inv.id}/resend`);
    assert.equal(r.status, 200, r.text);
    assert.ok(new Date(r.json.expiresAt) > new Date(Date.now() + 6 * 86_400_000));
    const newToken = tokenOf(sent[1]);
    assert.notEqual(newToken, oldToken);
    const guest = { password: 'another long password' };
    // The page of the link: organization, address and state, without a session; a replaced link answers like an unknown one.
    const page = await new Client(h.base).req('GET', `/api/v1/invitations/${newToken}`);
    assert.deepEqual([page.status, page.json], [200, { organization: (await owner.client.req('GET', '/api/v1/organizations')).json[0].name, email: inv.email, state: 'open' }]);
    assert.equal((await new Client(h.base).req('GET', `/api/v1/invitations/${oldToken}`)).status, 404);
    // No mail server here: the link comes back to the person who invites (see MailerService.configured).
    assert.ok(r.json.link.endsWith(`/invitation/${newToken}`));
    assert.equal((await new Client(h.base).req('POST', '/api/v1/invitations/accept', { token: oldToken, ...guest })).status, 404, 'old link is dead');
    assert.equal((await new Client(h.base).req('POST', '/api/v1/invitations/accept', { token: newToken, ...guest })).status, 200);
    assert.equal((await new Client(h.base).req('GET', `/api/v1/invitations/${newToken}`)).json.state, 'accepted');
    const audit = await owner.client.req('GET', `/api/v1/organizations/${owner.orgId}/audit`);
    assert.ok(audit.json.some((a: { action: string }) => a.action === 'invitation.resend'));
    assert.ok(!JSON.stringify(audit.json).includes('/invitation/'), 'no link in the audit log');
    assert.equal((await owner.client.req('POST', `${base}/${inv.id}/resend`)).status, 404, 'accepted: nothing to resend');

    // a stranger cannot resend; throttled per invitation
    const inv2 = (await owner.client.req('POST', base, { email: `resend2-${Date.now()}@e2e.test`, role: 'viewer' })).json;
    const stranger = await signup(h.base, 'stranger');
    assert.ok([403, 404].includes((await stranger.client.req('POST', `${base}/${inv2.id}/resend`)).status));
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await owner.client.req('POST', `${base}/${inv2.id}/resend`)).status);
    assert.deepEqual(codes, [200, 200, 200, 429]);
  } finally { mailer.send = orig; }
});

test('usage: totals unchanged, daily series covers the month up to today with zero days', async () => {
  const u = await signup(h.base, 'daily');
  const p = (await u.client.req('POST', '/api/v1/projects', { name: 'd' })).json;
  const { uuid7 } = await import('./harness.js');
  const ev = () => ({ id: uuid7(), event: 'x', ts: new Date().toISOString(), distinct_id: 'a' });
  assert.equal((await new Client(h.base).req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: '', batch: [ev(), ev()] })).status, 202);
  const r = await u.client.req('GET', `/api/v1/organizations/${u.orgId}/usage`);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.period && r.json.limits && r.json.usage);
  const today = new Date().toISOString().slice(0, 10);
  const daily = r.json.daily as Array<Record<string, number | string>>;
  assert.equal(daily[0].day, `${today.slice(0, 7)}-01`);
  assert.equal(daily.at(-1)!.day, today);
  assert.equal(daily.length, Number(today.slice(8)));
  assert.deepEqual(Object.keys(daily[0]).sort(), ['day', 'events', 'flag_evaluations', 'projects', 'replay_bytes', 'replay_sessions']);
  assert.equal(daily.at(-1)!.events, 2);
  assert.equal(daily.at(-1)!.projects, 1);
  assert.equal(daily.reduce((n, d) => n + Number(d.events), 0), 2);
});

test('usage: daily replay sessions count the first chunk of the month only, replay bytes the month\'s chunks', async () => {
  const u = await signup(h.base, 'dailyreplay');
  const p = (await u.client.req('POST', '/api/v1/projects', { name: 'dr' })).json;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const lastMonth = new Date(monthStart.getTime() - 3_600_000); // before the window: an older session
  const dayOne = new Date(monthStart.getTime() + 60_000);
  const chunks = [
    { sid: 'new-1', seq: 0, bytes: 10, at: dayOne }, { sid: 'new-1', seq: 1, bytes: 20, at: now }, // one session, counted once on day 1
    { sid: 'old', seq: 0, bytes: 1000, at: lastMonth }, { sid: 'old', seq: 1, bytes: 30, at: now }, // started last month: bytes of this month only, no session
    { sid: 'new-2', seq: 0, bytes: 40, at: now },
  ];
  for (const c of chunks) {
    await h.owner.query(`INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, created_at) VALUES ($1,$2,$3,$4,'dom',$5,$6,$7,$7,'x',$7)`,
      [p.id, u.orgId, c.sid, c.seq, `o/${u.orgId}/p/${p.id}/s/${c.sid}/${c.seq}.json.gz`, c.bytes, c.at.toISOString()]);
  }
  const r = await u.client.req('GET', `/api/v1/organizations/${u.orgId}/usage`);
  assert.equal(r.status, 200, r.text);
  const daily = r.json.daily as Array<{ day: string; replay_sessions: number; replay_bytes: number }>;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const expSessions: Record<string, number> = {}, expBytes: Record<string, number> = {};
  expSessions[iso(dayOne)] = (expSessions[iso(dayOne)] ?? 0) + 1; // new-1
  expSessions[iso(now)] = (expSessions[iso(now)] ?? 0) + 1; // new-2
  for (const c of chunks) if (c.at >= monthStart) expBytes[iso(c.at)] = (expBytes[iso(c.at)] ?? 0) + c.bytes;
  for (const d of daily) {
    assert.equal(d.replay_sessions, expSessions[d.day] ?? 0, `sessions ${d.day}`);
    assert.equal(d.replay_bytes, expBytes[d.day] ?? 0, `bytes ${d.day}`);
  }
  assert.equal(daily.reduce((n, d) => n + d.replay_sessions, 0), 2);
  assert.equal(daily.reduce((n, d) => n + d.replay_bytes, 0), 100);
});

test('annotation created over REST is audited with its author and via=api', async () => {
  const u = await signup(h.base, 'annotaudit');
  const p = (await u.client.req('POST', '/api/v1/projects', { name: 'aa' })).json;
  const r = await u.client.req('POST', `/api/v1/projects/${p.id}/annotations`, { ts: new Date().toISOString(), text: 'deploy 9.9' });
  assert.equal(r.status, 201, r.text);
  assert.ok(r.json.createdBy, 'the author stays recorded');
  const rows = (await h.owner.query(`SELECT actor, target, metadata FROM audit_log WHERE organization_id = $1 AND action = 'annotation.create'`, [u.orgId])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, r.json.id);
  assert.deepEqual(rows[0].metadata, { via: 'api' });
  assert.match(rows[0].actor, /^user:/);
});

test('login attempts are throttled per e-mail (429 + Retry-After)', async () => {
  const c = new Client(h.base);
  let last;
  for (let i = 0; i < 12; i++) last = await c.req('POST', '/api/v1/auth/login', { email: 'nobody-throttle@e2e.test', password: 'wrong password!' });
  assert.equal(last!.status, 429);
  assert.ok(Number(last!.headers.get('retry-after')) > 0);
});

test('inviting someone who is already a member is refused, whatever the case of the address', async () => {
  const o = await signup(h.base, 'member-again');
  const { email } = (await h.owner.query('SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.organization_id = $1', [o.orgId])).rows[0];
  const r = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/invitations`, { email: email.toUpperCase(), role: 'viewer' });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error, 'already_member');
  assert.equal((await h.owner.query('SELECT 1 FROM invitations WHERE organization_id = $1', [o.orgId])).rowCount, 0);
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

test('last owner: two concurrent demotions of the last two owners leave one owner', async () => {
  const A = await signup(h.base, 'owners-a');
  const B = await signup(h.base, 'owners-b');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'owner')`, [B.userId, A.orgId]);
  const base = `/api/v1/organizations/${A.orgId}/members`;
  const codes = (await Promise.all([
    A.client.req('PATCH', `${base}/${B.userId}`, { role: 'admin' }),
    B.client.req('PATCH', `${base}/${A.userId}`, { role: 'admin' }),
  ])).map((r) => r.status).sort();
  assert.equal(codes[0], 200);
  assert.ok([403, 409].includes(codes[1]), codes.join(',')); // 403 when the first demotion lands before the second request is authorized
  const owners = await h.owner.query(`SELECT count(*)::int n FROM memberships WHERE organization_id=$1 AND role='owner'`, [A.orgId]);
  assert.equal(owners.rows[0].n, 1);
});
