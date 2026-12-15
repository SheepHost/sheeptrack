// Throttling is per client, never a bucket every stranger can empty for an account: one client using up its own allowance
// leaves the same account usable from another client.
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness, MAIL_WAIT_MS } from './harness.js';

process.env.TRUST_PROXY = 'loopback'; // read when the app is imported: X-Forwarded-For stands for the client address

let h: Harness;
const mails: { to: string; text: string }[] = [];
before(async () => {
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, _s: string, text: string) => void mails.push({ to, text });
  // Frozen clock (Date only; timers run): the buckets refill as time passes, one login attempt every 18 s for the account
  // bucket, and 50 failed logins take longer than that on a busy runner. The tests count attempts, not time.
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
});
after(() => { mock.timers.reset(); return h?.close(); });

/** n-th address of one /64. */
const v6 = (n: number, block: number) => `2001:db8:${block}:${block}::${(n + 1).toString(16)}`;
const from = (ip: string) => new Client(h.base, { 'x-forwarded-for': ip });
const PASSWORD = 'correct horse battery';

test('login: a client that used its attempts on an account does not lock the owner out from elsewhere', async () => {
  const u = await signup(h.base, 'lock');
  const stranger = from('203.0.113.10');
  const codes: number[] = [];
  for (let i = 0; i < 11; i++) codes.push((await stranger.req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' })).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401));
  assert.equal(codes[10], 429, 'the stranger is throttled');
  assert.equal((await stranger.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, 'even with the right password, from that client');
  assert.equal((await from('203.0.113.11').req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 200, 'the owner, from another client, logs in');
});

test('login: past 50 attempts on an account, a known client (device cookie) still logs in; unknown, tampered-cookie clients get 429', async () => {
  const u = await signup(h.base, 'device');
  const owner = from('203.0.113.100');
  assert.equal((await owner.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 200);
  const cookieName = [...owner.cookies.keys()].find((k) => k.startsWith('st_dev_'))!;
  assert.ok(cookieName, 'a device cookie was issued');
  const dev = owner.cookies.get(cookieName)!;
  assert.ok(!dev.includes(u.userId) && !dev.includes(u.email), 'nothing readable in the cookie');
  for (let i = 0; i < 49; i++) assert.equal((await from(v6(i, 40 + (i % 5))).req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' })).status, 401, `failure ${i + 1}`);
  const stranger = from('203.0.113.101');
  assert.equal((await stranger.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, 'unknown client, right password');
  // A known client from a new address logs in and does not refill the bucket for the others.
  const back = new Client(h.base, { 'x-forwarded-for': '203.0.113.102' });
  back.cookies.set(cookieName, dev);
  assert.equal((await back.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 200, 'owner with the cookie');
  assert.equal((await from('203.0.113.103').req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, 'still closed to unknown clients');
  const [exp, id, epoch, mac] = dev.split('.');
  for (const [label, value] of [['tampered signature', `${exp}.${id}.${epoch}.${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`], ['edited expiry', `${Number(exp) + 86_400_000}.${id}.${epoch}.${mac}`], ['expired', `${Date.now() - 1000}.${id}.${epoch}.${mac}`], ['garbage', 'x']]) {
    const c = new Client(h.base, { 'x-forwarded-for': '203.0.113.104' });
    c.cookies.set(cookieName, value);
    assert.equal((await c.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, label);
  }
  const other = await signup(h.base, 'device-other');
  assert.equal((await from('203.0.113.105').req('POST', '/api/v1/auth/login', { email: other.email, password: PASSWORD })).status, 200, 'another account is unaffected');
});

test('login: 60 parallel guesses from 60 clients let exactly 50 through, the rest get 429', async () => {
  const u = await signup(h.base, 'race');
  const codes = await Promise.all(Array.from({ length: 60 }, (_, i) => from(`198.51.100.${i + 1}`).req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' }).then((r) => r.status)));
  assert.equal(codes.filter((c) => c === 401).length, 50);
  assert.equal(codes.filter((c) => c === 429).length, 10);
});

test('login: a known device that fails 10 times loses its bypass', async () => {
  const u = await signup(h.base, 'devfail');
  const owner = from('203.0.113.120');
  await owner.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD });
  const name = [...owner.cookies.keys()].find((k) => k.startsWith('st_dev_'))!;
  const dev = owner.cookies.get(name)!;
  for (let i = 0; i < 50; i++) await from(v6(i, 50 + (i % 5))).req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' });
  const attempt = (ip: string, password: string) => { const c = from(ip); c.cookies.set(name, dev); return c.req('POST', '/api/v1/auth/login', { email: u.email, password }).then((r) => r.status); };
  for (let i = 0; i < 10; i++) assert.equal(await attempt(`203.0.113.${130 + i}`, 'wrong password 123'), 401, `failure ${i + 1}`);
  assert.equal(await attempt('203.0.113.141', PASSWORD), 429, 'the cookie no longer opens the door');
});

test('recovery: a reset clears the account bucket and sets a device cookie; older cookies stop working; known browsers bypass the mail ceiling', async () => {
  const u = await signup(h.base, 'recover');
  const owner = from('203.0.113.160');
  await owner.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD });
  const name = [...owner.cookies.keys()].find((k) => k.startsWith('st_dev_'))!;
  const oldDev = owner.cookies.get(name)!;
  const withCookie = (ip: string, value = oldDev) => { const c = from(ip); c.cookies.set(name, value); return c; };
  const { AuthService } = await import('../auth/auth.service.js'); // not a static import: the config is read on import, after TRUST_PROXY is set above
  const drain = () => h.app.get(AuthService, { strict: false }).drain(MAIL_WAIT_MS);
  const mailsTo = () => mails.filter((m) => m.to === u.email);
  for (let i = 0; i < 5; i++) await from(`203.0.113.${170 + i}`).req('POST', '/api/v1/auth/forgot-password', { email: u.email });
  await drain();
  assert.equal(mailsTo().length, 5);
  await from('203.0.113.180').req('POST', '/api/v1/auth/forgot-password', { email: u.email });
  await drain();
  assert.equal(mailsTo().length, 5, 'ceiling reached for an unknown browser');
  assert.equal((await withCookie('203.0.113.181').req('POST', '/api/v1/auth/forgot-password', { email: u.email })).status, 204);
  await drain();
  assert.equal(mailsTo().length, 6, 'known browser: mailed past the ceiling');
  // Exhaust the account bucket, then reset with the last link.
  for (let i = 0; i < 50; i++) await from(v6(i, 60 + (i % 5))).req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' });
  assert.equal((await from('203.0.113.182').req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429);
  const token = new URL(/https?:\S+/.exec(mailsTo()[5].text)![0]).searchParams.get('token')!;
  const fresh = from('203.0.113.183');
  const NEW = 'a brand new password 42';
  assert.equal((await fresh.req('POST', '/api/v1/auth/reset-password', { token, password: NEW })).status, 204);
  assert.ok([...fresh.cookies.keys()].some((k) => k.startsWith('st_dev_')), 'the reset response sets a device cookie');
  assert.equal((await from('203.0.113.184').req('POST', '/api/v1/auth/login', { email: u.email, password: NEW })).status, 200, 'bucket cleared: any client can log in');
  // The cookie issued before the reset no longer counts; the one from the reset does.
  await withCookie('203.0.113.185').req('POST', '/api/v1/auth/forgot-password', { email: u.email });
  await drain();
  assert.equal(mailsTo().length, 6, 'old cookie: held by the ceiling');
  const nextClient = from('203.0.113.186');
  nextClient.cookies.set(name, fresh.cookies.get(name)!);
  await nextClient.req('POST', '/api/v1/auth/forgot-password', { email: u.email });
  await drain();
  assert.equal(mailsTo().length, 7, 'new cookie: mailed');
});

test('recovery with TOTP: a reset sets no device cookie, keeps the account bucket and the TOTP bucket', async () => {
  const { Secret, TOTP } = await import('otpauth');
  const enable = async (label: string) => {
    const u = await signup(h.base, label);
    const enroll = await u.client.req('POST', '/api/v1/auth/totp/enroll');
    const totp = new TOTP({ secret: Secret.fromBase32(enroll.json.secret), digits: 6, period: 30, algorithm: 'SHA1' });
    assert.equal((await u.client.req('POST', '/api/v1/auth/totp/verify', { code: totp.generate() })).status, 200);
    return u;
  };
  const reset = async (u: { email: string }, ip: string, password: string) => {
    const { AuthService } = await import('../auth/auth.service.js');
    const before = mails.filter((m) => m.to === u.email).length;
    await from(ip).req('POST', '/api/v1/auth/forgot-password', { email: u.email });
    await h.app.get(AuthService, { strict: false }).drain(MAIL_WAIT_MS);
    const mail = mails.filter((m) => m.to === u.email)[before];
    const token = new URL(/https?:\S+/.exec(mail.text)![0]).searchParams.get('token')!;
    const c = from(ip.replace(/\d+$/, (n) => String(Number(n) + 1)));
    assert.equal((await c.req('POST', '/api/v1/auth/reset-password', { token, password })).status, 204);
    return c;
  };
  const NEW = 'a brand new password 43';
  const a = await enable('totp-reset-a');
  for (let i = 0; i < 50; i++) await from(v6(i, 70 + (i % 5))).req('POST', '/api/v1/auth/login', { email: a.email, password: 'wrong password 123' });
  const ca = await reset(a, '203.0.113.200', NEW);
  assert.ok(![...ca.cookies.keys()].some((k) => k.startsWith('st_dev_')), 'no device cookie after a reset with TOTP');
  assert.equal((await from('203.0.113.210').req('POST', '/api/v1/auth/login', { email: a.email, password: NEW })).status, 429, 'failed-login bucket kept');
  const b = await enable('totp-reset-b');
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await from(`203.0.113.${220 + i}`).req('POST', '/api/v1/auth/login', { email: b.email, password: PASSWORD, totp: '000000' })).status);
  assert.ok(codes.includes(429), 'the TOTP bucket fills up');
  await reset(b, '203.0.113.230', NEW);
  assert.equal((await from('203.0.113.240').req('POST', '/api/v1/auth/login', { email: b.email, password: NEW, totp: '000000' })).status, 429, 'TOTP bucket kept');
});

test('forgot-password: at most 5 mails per hour to one address, whatever the clients; the answer stays 204', async () => {
  const u = await signup(h.base, 'mailcap');
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await from(`203.0.113.${150 + i}`).req('POST', '/api/v1/auth/forgot-password', { email: u.email })).status);
  await h.app.get((await import('./../auth/auth.service.js')).AuthService, { strict: false }).drain(MAIL_WAIT_MS);
  assert.deepEqual(codes, Array(7).fill(204));
  assert.equal(mails.filter((m) => m.to === u.email).length, 5);
});

test('forgot-password and resend-verification: per client and address, the owner from another client is not blocked', async () => {
  const u = await signup(h.base, 'mailreq');
  for (const path of ['forgot-password', 'resend-verification']) {
    const stranger = from(path === 'forgot-password' ? '203.0.113.20' : '203.0.113.21');
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await stranger.req('POST', `/api/v1/auth/${path}`, { email: u.email })).status);
    assert.deepEqual(codes, [204, 204, 204, 429], path);
    assert.ok((await from(`203.0.113.3${path.length % 10}`).req('POST', `/api/v1/auth/${path}`, { email: u.email })).status === 204, `${path}: the owner is served`);
  }
});

test('forgot-password: a client asking for many addresses hits the per-client budget (5 per hour)', async () => {
  const c = from(v6(0, 11));
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await c.req('POST', '/api/v1/auth/forgot-password', { email: `spread-${randomUUID()}@e2e.test` })).status);
  assert.deepEqual(codes, [204, 204, 204, 204, 204, 429]);
  assert.equal((await from(v6(0, 12)).req('POST', '/api/v1/auth/forgot-password', { email: `spread-${randomUUID()}@e2e.test` })).status, 204, 'another /64');
});

test('invitations: 20 per user and hour, then 429; another organization is not affected', async () => {
  const a = await signup(h.base, 'inv-a');
  const b = await signup(h.base, 'inv-b');
  const codes: number[] = [];
  for (let i = 0; i < 21; i++) codes.push((await a.client.req('POST', `/api/v1/organizations/${a.orgId}/invitations`, { email: `g${i}-${randomUUID()}@e2e.test`, role: 'viewer' })).status);
  assert.deepEqual(codes.slice(0, 20), Array(20).fill(201));
  assert.equal(codes[20], 429);
  assert.equal((await b.client.req('POST', `/api/v1/organizations/${b.orgId}/invitations`, { email: `g-${randomUUID()}@e2e.test`, role: 'viewer' })).status, 201);
});

test('organization creation: 5 per user and hour, then 429; another user is not affected', async () => {
  const a = await signup(h.base, 'org-a');
  const b = await signup(h.base, 'org-b');
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) codes.push((await a.client.req('POST', '/api/v1/organizations', { name: `extra-${i}` })).status);
  assert.deepEqual(codes, [201, 201, 201, 201, 201, 429]);
  assert.equal((await b.client.req('POST', '/api/v1/organizations', { name: 'mine' })).status, 201);
});
