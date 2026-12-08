import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { config } from '../config.js';
import { AuthService } from './auth.service.js';

const PASSWORD = 'correct horse battery';

async function setup() {
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com', passwordHash: await argon2.hash(PASSWORD, { type: argon2.argon2id }), emailVerifiedAt: new Date(), totpEnabled: false };
  const other = { ...user, id: '22222222-2222-4222-8222-222222222222', email: 'other@example.com' };
  const prisma = {
    user: { findUnique: async ({ where }: { where: { email: string } }) => [user, other].find((u) => u.email === where.email) ?? null, update: async () => user },
    orgDomain: { findFirst: async () => null },
  };
  const auth = new AuthService(prisma as never, new JwtService({ secret: config.jwtSecret }), {} as never, {} as never);
  let n = 0;
  const ip = () => `198.51.100.${++n}`; // a new client every call, so only the account bucket can refuse
  const fail = (email = user.email, cookies?: Record<string, unknown>) => auth.login(email, 'wrong password 123', undefined, ip(), cookies).then(() => 0, (e: any) => e.getStatus());
  return { auth, user, other, ip, fail };
}

test('device cookie: valid for its account only; tampered, expired, foreign or malformed values are unknown', async () => {
  const { auth, user, other } = await setup();
  const good = auth.signDevice(user.id);
  assert.equal(auth.isKnownDevice(user.id, good), true);
  assert.equal(auth.isKnownDevice(other.id, good), false, 'issued for another account');
  assert.equal(auth.isKnownDevice(user.id, good.slice(0, -2) + (good.endsWith('AA') ? 'BB' : 'AA')), false, 'bad signature');
  const [exp, id, mac] = good.split('.');
  assert.equal(auth.isKnownDevice(user.id, `${Number(exp) + 1}.${id}.${mac}`), false, 'expiry edited');
  assert.equal(auth.isKnownDevice(user.id, auth.signDevice(user.id, Date.now() - 91 * 86_400_000)), false, 'expired');
  const justBefore = auth.signDevice(user.id, Date.now() - 89 * 86_400_000);
  assert.equal(auth.isKnownDevice(user.id, justBefore), true, 'still valid at 89 days');
  for (const bad of [undefined, null, '', 'a.b', 'a.b.c.d', 42, 'x'.repeat(500), {}]) assert.equal(auth.isKnownDevice(user.id, bad), false);
  assert.ok(!good.includes(user.id), 'no user id in clear');
});

test('login: 50 failures on one account from many clients, then 429 for unknown clients, while a known client still gets in', async () => {
  const { auth, user, ip, fail } = await setup();
  const cookies = { [auth.deviceCookieName(user.id)]: auth.signDevice(user.id) };
  for (let i = 0; i < 50; i++) assert.equal(await fail(), 401, `attempt ${i + 1}`);
  assert.equal(await fail(), 429, 'the 51st, from yet another client');
  assert.equal(await auth.login(user.email, PASSWORD, undefined, ip()).then(() => 200, (e: any) => e.getStatus()), 429, 'unknown client, even with the right password');
  const bad = { [auth.deviceCookieName(user.id)]: auth.signDevice(user.id).replace(/.$/, 'x') };
  assert.equal(await fail(user.email, bad), 429, 'tampered cookie = unknown');
  const old = { [auth.deviceCookieName(user.id)]: auth.signDevice(user.id, Date.now() - 100 * 86_400_000) };
  assert.equal(await fail(user.email, old), 429, 'expired cookie = unknown');
  assert.equal((await auth.login(user.email, PASSWORD, undefined, ip(), cookies)).id, user.id, 'known client logs in');
  assert.equal(await fail(user.email, cookies), 401, 'a known client with a wrong password is told so, not locked');
  assert.equal(await fail('other@example.com'), 401, 'another account is not affected');
  assert.equal(await fail('nobody@example.com'), 401);
});

test('login: a successful login does not refill the account bucket, and unknown addresses are limited like existing ones', async () => {
  const { auth, user, ip, fail } = await setup();
  const cookies = { [auth.deviceCookieName(user.id)]: auth.signDevice(user.id) };
  for (let i = 0; i < 50; i++) await fail();
  await auth.login(user.email, PASSWORD, undefined, ip(), cookies);
  assert.equal(await fail(), 429, 'still exhausted for unknown clients');
  for (let i = 0; i < 50; i++) assert.equal(await fail('ghost@example.com'), 401);
  assert.equal(await fail('ghost@example.com'), 429, 'no account oracle: same limit for an unknown address');
});
