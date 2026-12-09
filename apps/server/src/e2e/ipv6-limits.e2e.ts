// Per-IP limits group IPv6 clients by /64 (a subscriber owns the whole block): a client rotating the low 64 bits must not get a fresh budget.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

process.env.TRUST_PROXY = 'loopback'; // read when the app is imported: X-Forwarded-For stands for the client address

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string; publicKey: string };
/** n-th address of one /64. */
const v6 = (n: number, block = 1) => `2001:db8:${block}:${block}::${(n + 1).toString(16)}`;
const from = (ip: string) => new Client(h.base, { 'x-forwarded-for': ip, origin: 'https://shop.example.com' });

before(async () => {
  h = await start();
  A = await signup(h.base, 'v6');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'v6', allowedOrigins: ['https://shop.example.com'] })).json;
});
after(() => h?.close());

test('login attempts: one /64 shares the per-IP budget (30), another /64 has its own', async () => {
  const attempt = (ip: string) => from(ip).req('POST', '/api/v1/auth/login', { email: `nobody-${randomUUID()}@e2e.test`, password: 'wrong password 123' });
  const statuses: number[] = [];
  for (let i = 0; i < 31; i++) statuses.push((await attempt(v6(i))).status);
  assert.deepEqual(statuses.slice(0, 30), Array(30).fill(401));
  assert.equal(statuses[30], 429, 'the 31st attempt from the same /64 is throttled');
  assert.equal((await attempt(v6(0, 2))).status, 401, 'a different /64 is not');
  assert.equal((await attempt('198.51.100.7')).status, 401, 'nor an IPv4 client');
});

test('server-side flag evaluation: one /64 shares the per-IP budget (30)', async () => {
  const flags = (ip: string) => from(ip).req('POST', '/i/v1/flags', { api_key: project.publicKey, distinct_id: `u-${randomUUID()}` });
  // The bucket refills at 3 requests per second: on a slow runner a few tokens come back while the burst is sent, so the test
  // allows that many extra answers before the 429 instead of expecting it at exactly the 31st request.
  const started = Date.now();
  const statuses: number[] = [];
  for (let i = 0; i < 60 && statuses.at(-1) !== 429; i++) statuses.push((await flags(v6(i, 3))).status);
  const refilled = Math.ceil(((Date.now() - started) / 1000) * 3);
  const ok = statuses.filter((s) => s === 200).length;
  assert.equal(statuses.at(-1), 429, 'the /64 is throttled');
  assert.ok(ok >= 30 && ok <= 30 + refilled, `${ok} answers before the 429, expected 30 plus at most ${refilled} refilled`);
  assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
  assert.equal((await flags(v6(0, 4))).status, 200);
});

test('share links: failed token guesses of one /64 share the failure budget (10)', async () => {
  const guess = (ip: string) => from(ip).req('GET', `/api/v1/share/${randomUUID().replaceAll('-', '')}`);
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await guess(v6(i, 5))).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(404));
  assert.equal(statuses[10], 429);
  assert.equal((await guess(v6(0, 6))).status, 404);
});
