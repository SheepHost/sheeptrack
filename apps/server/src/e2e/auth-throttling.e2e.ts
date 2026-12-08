// Throttling is per client, never a bucket every stranger can empty for an account: one client using up its own allowance
// leaves the same account usable from another client.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

process.env.TRUST_PROXY = 'loopback'; // read when the app is imported: X-Forwarded-For stands for the client address

let h: Harness;
const mails: { to: string; text: string }[] = [];
before(async () => {
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, _s: string, text: string) => void mails.push({ to, text });
});
after(() => h?.close());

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

test('login: past 50 failures on an account, a known client (device cookie) still logs in; unknown, tampered-cookie clients get 429', async () => {
  const u = await signup(h.base, 'device');
  const owner = from('203.0.113.100');
  assert.equal((await owner.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 200);
  const cookieName = [...owner.cookies.keys()].find((k) => k.startsWith('st_dev_'))!;
  assert.ok(cookieName, 'a device cookie was issued');
  const dev = owner.cookies.get(cookieName)!;
  assert.ok(!dev.includes(u.userId) && !dev.includes(u.email), 'nothing readable in the cookie');
  for (let i = 0; i < 50; i++) assert.equal((await from(v6(i, 40 + (i % 5))).req('POST', '/api/v1/auth/login', { email: u.email, password: 'wrong password 123' })).status, 401, `failure ${i + 1}`);
  const stranger = from('203.0.113.101');
  assert.equal((await stranger.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, 'unknown client, right password');
  // A known client from a new address logs in and does not refill the bucket for the others.
  const back = new Client(h.base, { 'x-forwarded-for': '203.0.113.102' });
  back.cookies.set(cookieName, dev);
  assert.equal((await back.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 200, 'owner with the cookie');
  assert.equal((await from('203.0.113.103').req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, 'still closed to unknown clients');
  const [exp, id, mac] = dev.split('.');
  for (const [label, value] of [['tampered signature', `${exp}.${id}.${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`], ['edited expiry', `${Number(exp) + 86_400_000}.${id}.${mac}`], ['expired', `${Date.now() - 1000}.${id}.${mac}`], ['garbage', 'x']]) {
    const c = new Client(h.base, { 'x-forwarded-for': '203.0.113.104' });
    c.cookies.set(cookieName, value);
    assert.equal((await c.req('POST', '/api/v1/auth/login', { email: u.email, password: PASSWORD })).status, 429, label);
  }
  const other = await signup(h.base, 'device-other');
  assert.equal((await from('203.0.113.105').req('POST', '/api/v1/auth/login', { email: other.email, password: PASSWORD })).status, 200, 'another account is unaffected');
});

test('forgot-password: at most 5 mails per hour to one address, whatever the clients; the answer stays 204', async () => {
  const u = await signup(h.base, 'mailcap');
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await from(`203.0.113.${150 + i}`).req('POST', '/api/v1/auth/forgot-password', { email: u.email })).status);
  await h.app.get((await import('./../auth/auth.service.js')).AuthService, { strict: false }).drain();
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
