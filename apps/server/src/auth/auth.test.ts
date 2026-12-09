import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { Secret, TOTP } from 'otpauth';
import { config } from '../config.js';
import { encrypt } from '../core/crypto.js';
import { AuthService, BACKUP_CODE_COUNT, SESSION_COOKIE, generateBackupCodes, normalizeSecondFactor } from './auth.service.js';
import { sha256 } from '../core/crypto.js';
import { implicitLinkAllowed } from './oidc.service.js';
import { isDisposable } from './disposable.js';
import { dnsRecordValue, txtMatches } from './sso.service.js';

const jwt = new JwtService({ secret: config.jwtSecret, signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } });
const users = new Map<string, { sessionVersion: number; totpLastStep: number | null }>();
const fakePrisma = {
  user: {
    findUnique: async ({ where }: { where: { id: string } }) => users.get(where.id) ?? { sessionVersion: 0, totpLastStep: null },
    updateMany: async ({ where, data }: { where: { id: string; OR: [unknown, { totpLastStep: { lt: number } }] }; data: { totpLastStep: number } }) => {
      const u = users.get(where.id)!;
      if (u.totpLastStep !== null && u.totpLastStep >= where.OR[1].totpLastStep.lt) return { count: 0 };
      u.totpLastStep = data.totpLastStep;
      return { count: 1 };
    },
  },
};
const auth = new AuthService(fakePrisma as never, jwt, {} as never, {} as never);
const asCookie = (token: string) => ({ headers: {}, cookies: { [SESSION_COOKIE]: token } }) as unknown as Request;

test('session token: accepted only with typ=session and a UUID subject', async () => {
  const sub = randomUUID();
  const ok = await auth.signToken('session', { sub, org: randomUUID() }, 60);
  assert.equal((await auth.authenticate(asCookie(ok)))?.id, sub);

  // Same secret, other purposes: an OIDC state cookie must never work as a session.
  const state = await auth.signToken('oidc-state', { sub, verifier: 'v', state: 's', nonce: 'n' }, 60);
  assert.equal(await auth.authenticate(asCookie(state)), null);
  const pending = await auth.signToken('oidc-totp', { sub }, 60);
  assert.equal(await auth.authenticate(asCookie(pending)), null);

  const untyped = await jwt.signAsync({ sub }, { expiresIn: 60 });
  assert.equal(await auth.authenticate(asCookie(untyped)), null, 'legacy/untyped token');
  for (const bad of [undefined, '', 'admin', '1', 'not-a-uuid']) {
    const t = await jwt.signAsync({ ...(bad === undefined ? {} : { sub: bad }), typ: 'session' }, { expiresIn: 60 });
    assert.equal(await auth.authenticate(asCookie(t)), null, `sub=${String(bad)}`);
  }
});

test('token types are not interchangeable', async () => {
  const session = await auth.signToken('session', { sub: randomUUID() }, 60);
  const state = await auth.signToken('oidc-state', { verifier: 'v', state: 's', nonce: 'n' }, 60);
  assert.equal(await auth.readToken('oidc-state', session), null, 'session cookie as OIDC state');
  assert.equal(await auth.readToken('oidc-totp', state), null);
  assert.ok(await auth.readToken('oidc-state', state));
  assert.equal(await auth.readToken('oidc-state', 'garbage'), null);
  assert.equal(await auth.readToken('oidc-state', undefined), null);
});

test('disposable e-mail domains are refused, subdomains included', () => {
  assert.ok(isDisposable('x@mailinator.com'));
  assert.ok(isDisposable('x@Foo.YopMail.com'));
  assert.ok(!isDisposable('x@gmail.com'));
  assert.ok(!isDisposable('x@notmailinator.com'));
});

test('DNS TXT verification compares the joined record chunks', async () => {
  const resolver = (rows: string[][]) => async (name: string) => { assert.equal(name, '_sheeptrack-verify.acme.test'); return rows; };
  assert.ok(await txtMatches('acme.test', 'tok', resolver([['other'], ['sheeptrack-verific', 'ation=tok']])));
  assert.ok(!await txtMatches('acme.test', 'tok', resolver([[dnsRecordValue('nope')]])));
  assert.ok(!await txtMatches('acme.test', 'tok', async () => { throw new Error('NXDOMAIN'); }));
});

test('implicit OIDC linking: only verified accounts without password or TOTP', () => {
  const ok = { passwordHash: null, totpEnabled: false, emailVerifiedAt: new Date() };
  assert.ok(implicitLinkAllowed(ok));
  assert.ok(!implicitLinkAllowed({ ...ok, passwordHash: 'x' }));
  assert.ok(!implicitLinkAllowed({ ...ok, totpEnabled: true }));
  assert.ok(!implicitLinkAllowed({ ...ok, emailVerifiedAt: null }));
});

test('assertPublicUrl rejects internal addresses and accepts public ones', async () => {
  const { assertPublicUrl } = await import('../core/ssrf.js');
  const res = (...a: string[]) => async () => a.map((address) => ({ address }));
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', 'ff02::1', '::ffff:10.0.0.1', '::10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:c0a8:101::', '2001:db8::1', '100::1', '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '192.0.0.1', '255.255.255.255', '64:ff9b:1::a9fe:a9fe', '::ffff:0:a9fe:a9fe', '2001:0:4136:e378::1', '5f00::1']) {
    await assert.rejects(assertPublicUrl('https://x.test/', res(ip)), /not public/, ip);
  }
  await assert.rejects(assertPublicUrl('https://x.test/', res('8.8.8.8', '10.0.0.1')), /not public/);
  await assert.rejects(assertPublicUrl('https://[::1]/'), /not public/);
  await assert.rejects(assertPublicUrl('https://x.test/', res()));
  await assertPublicUrl('https://x.test/', res('93.184.216.34'));
  await assertPublicUrl('https://x.test/', res('2606:4700::1111'));
  await assertPublicUrl('https://x.test/', res('::ffff:8.8.8.8'));
});

test('SSO issuer of an organization must be public https (400)', async () => {
  const { SsoController } = await import('../orgs/sso.controller.js');
  const prisma = { organization: { findUniqueOrThrow: async () => ({ plan: null }) } };
  const c = new SsoController(prisma as never, {} as never, { has: async () => true, assert: async () => undefined });
  const t = { principal: { kind: 'user' } } as never;
  for (const issuer of ['http://idp.example.com', 'https://localhost', 'https://127.0.0.1']) {
    await assert.rejects(c.put(t, 'o', { issuer, clientId: 'x', clientSecret: 's' } as never), (e: { getStatus(): number }) => e.getStatus() === 400, issuer);
  }
});

test('pinnedLookup rejects blocked addresses and passes public ones', async () => {
  const { pinnedLookup } = await import('../core/ssrf.js');
  const run = (addr: string, all: boolean) => new Promise<unknown>((res, rej) =>
    pinnedLookup(async () => [{ address: addr }])('x.test', { all }, (e, a) => (e ? rej(e) : res(a))));
  await assert.rejects(run('169.254.169.254', false), /not public/);
  await assert.rejects(run('64:ff9b::7f00:1', true), /not public/);
  await assert.rejects(run('2002:7f00:1::', true), /not public/);
  assert.equal(await run('93.184.216.34', false), '93.184.216.34');
  assert.deepEqual(await run('93.184.216.34', true), [{ address: '93.184.216.34', family: 4 }]);
});

test('session version: a bumped version revokes older tokens, tokens without sv count as 0', async () => {
  const sub = randomUUID();
  users.set(sub, { sessionVersion: 0, totpLastStep: null });
  const legacy = await jwt.signAsync({ sub, typ: 'session' }, { expiresIn: 60 });
  assert.equal((await auth.authenticate(asCookie(legacy)))?.id, sub);
  users.get(sub)!.sessionVersion = 1;
  assert.equal(await auth.authenticate(asCookie(legacy)), null, 'revoked');
  const fresh = await auth.signToken('session', { sub, sv: 1 }, 60);
  assert.equal((await auth.authenticate(asCookie(fresh)))?.id, sub);
});

test('TOTP: a valid code is accepted once (no replay)', async () => {
  const id = randomUUID();
  users.set(id, { sessionVersion: 0, totpLastStep: null });
  const secret = new Secret({ size: 20 }).base32;
  const user = { id, email: 'a@b.fr', totpSecret: encrypt(secret) };
  const code = new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30 }).generate();
  assert.equal(await auth.useTotp(user, code), true);
  assert.equal(await auth.useTotp(user, code), false, 'same code replayed');
});

test('backup codes: 10 distinct codes in xxxxx-xxxxx form, stored only as hashes of the normalised code', () => {
  for (let i = 0; i < 200; i++) {
    const { codes, hashes } = generateBackupCodes();
    assert.equal(codes.length, BACKUP_CODE_COUNT);
    assert.equal(new Set(codes).size, BACKUP_CODE_COUNT);
    for (const c of codes) assert.match(c, /^[abcdefghjkmnpqrstuvwxyz2-9]{5}-[abcdefghjkmnpqrstuvwxyz2-9]{5}$/);
    assert.deepEqual(hashes, codes.map((c) => sha256(normalizeSecondFactor(c))));
  }
});

test('second factor input: spaces, dashes and case are ignored', () => {
  assert.equal(normalizeSecondFactor(' ABCDE - fghjk '), 'abcdefghjk');
  assert.equal(normalizeSecondFactor('123 456'), '123456');
  assert.equal(normalizeSecondFactor(''), '');
});
