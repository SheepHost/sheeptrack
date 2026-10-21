import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { config } from '../config.js';
import { AuthService, SESSION_COOKIE } from './auth.service.js';
import { implicitLinkAllowed } from './oidc.service.js';
import { isDisposable } from './disposable.js';
import { dnsRecordValue, txtMatches } from './sso.service.js';

const jwt = new JwtService({ secret: config.jwtSecret, signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } });
const auth = new AuthService({} as never, jwt, {} as never, {} as never);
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
