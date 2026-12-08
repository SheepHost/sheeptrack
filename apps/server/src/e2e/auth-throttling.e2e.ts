// Throttling is per client, never a bucket every stranger can empty for an account: one client using up its own allowance
// leaves the same account usable from another client.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

process.env.TRUST_PROXY = 'loopback'; // read when the app is imported: X-Forwarded-For stands for the client address

let h: Harness;
before(async () => { h = await start(); });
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
