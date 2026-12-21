import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { ForbiddenException } from '@nestjs/common';
import { config } from '../config.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { OIDC_COOKIE } from './oidc.service.js';

type Row = { id: string; email: string; passwordHash: string | null; totpEnabled: boolean; emailVerifiedAt: Date | null; oidcIssuer?: string | null; oidcSubject?: string | null; sessionVersion: number };
const alice = (over: Partial<Row> = {}): Row => ({ id: 'u1', email: 'alice@example.com', passwordHash: null, totpEnabled: false, emailVerifiedAt: new Date(), oidcIssuer: 'iss', oidcSubject: 'sub-alice', sessionVersion: 0, ...over });

/** The real controller and token signing over a fake provider and database. */
function setup(o: { users?: Row[]; signup?: boolean; finish?: () => Promise<never>; startFails?: boolean; session?: string; ssoEnforced?: boolean } = {}) {
  const users = o.users ?? [alice()];
  const prisma = {
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string; oidcIssuer_oidcSubject?: { oidcSubject: string } } }) =>
        users.find((u) => (where.id ? u.id === where.id : where.email ? u.email === where.email : u.oidcSubject === where.oidcIssuer_oidcSubject!.oidcSubject)) ?? null,
      findUniqueOrThrow: async () => ({ sessionVersion: 0 }),
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(users.find((u) => u.id === where.id)!, data),
      count: async () => users.length,
    },
    membership: { findFirst: async () => null },
  };
  const auth = new AuthService(prisma as never, new JwtService({ secret: config.jwtSecret }), {} as never, { configured: false } as never, { enforcedFor: async () => !!o.ssoEnforced });
  auth.signupAllowed = async () => !!o.signup;
  auth.authenticate = async () => (o.session ? { kind: 'user', id: o.session } : null) as never;
  const oidc = {
    start: async () => { if (o.startFails) throw new Error('getaddrinfo ENOTFOUND idp.internal'); return { url: 'https://idp.example/authorize', checks: { verifier: 'v', state: 's', nonce: 'n' } }; },
    finish: o.finish ?? (async () => ({ issuer: 'iss', subject: 'sub-alice', email: 'alice@example.com', emailVerified: true, name: 'Alice' })),
  };
  const ctl = new AuthController(auth, oidc as never, prisma as never);
  (ctl as unknown as { log: object }).log = { warn: () => undefined, error: () => undefined };
  const jar: Record<string, string> = {};
  const res = () => {
    const r = { location: '', redirect: (l: string) => { r.location = l; }, cookie: (k: string, v: string) => { jar[k] = v; }, clearCookie: (k: string) => { delete jar[k]; } };
    return r as unknown as Response & { location: string };
  };
  const req = (url = '/api/v1/auth/oidc/callback?code=c&state=s') => ({ cookies: { ...jar }, originalUrl: url, ip: '192.0.2.1', headers: {} }) as unknown as Request;
  /** Goes to the provider and comes back; returns where the browser ends up. */
  const signIn = async (redirect?: unknown) => {
    const out = res();
    await ctl.oidcLogin(redirect as string | undefined, out);
    assert.equal(out.location, 'https://idp.example/authorize');
    const back = res();
    await ctl.oidcCallback(req(), back);
    return back.location;
  };
  return { ctl, auth, jar, res, req, signIn, users };
}

test('SSO sign-in comes back to the page that asked for it', async () => {
  assert.equal(await setup().signIn('/invitation/tok?x=1'), '/invitation/tok?x=1');
  assert.equal(await setup().signIn(), '/');
});

test('SSO sign-in never leaves the site, whatever the redirect parameter holds', async () => {
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/\t/evil.example', '/x\r\nLocation: https://evil.example', ['/a', '//evil.example']]) {
    assert.equal(await setup().signIn(bad), '/', JSON.stringify(bad));
  }
});

test('second factor after SSO: the code page opens, and keeps the page to come back to', async () => {
  const totp = () => setup({ users: [alice({ totpEnabled: true })] });
  assert.equal(await totp().signIn('/flags?project=1'), '/login/totp?redirect=%2Fflags%3Fproject%3D1');
  assert.equal(await totp().signIn(), '/login/totp');
});

test('every refusal goes back to the login page with a code, and keeps the redirect', async () => {
  const password = alice({ passwordHash: 'x', oidcIssuer: null, oidcSubject: null });
  assert.equal(await setup({ users: [password] }).signIn('/flags'), '/login?sso=account_exists&redirect=%2Fflags');
  assert.equal(await setup({ users: [] }).signIn(), '/login?sso=no_account');
  assert.equal(await setup({ ssoEnforced: true }).signIn(), '/login?sso=required');
  const refused = (error?: string) => async (): Promise<never> => { throw Object.assign(new Error('<b>text from the provider</b>'), { error }); };
  assert.equal(await setup({ finish: refused('access_denied') }).signIn(), '/login?sso=cancelled');
  assert.equal(await setup({ finish: refused('server_error') }).signIn(), '/login?sso=failed');
});

test('an expired or foreign state cookie, and a provider that cannot be reached, also end on the login page', async () => {
  const s = setup();
  const late = s.res();
  await s.ctl.oidcCallback(s.req(), late);
  assert.equal(late.location, '/login?sso=expired');
  s.jar[OIDC_COOKIE] = await s.auth.signToken('session', { sub: 'u1' }, 60);
  const foreign = s.res();
  await s.ctl.oidcCallback(s.req(), foreign);
  assert.equal(foreign.location, '/login?sso=expired');
  const down = setup({ startFails: true }), out = down.res();
  await down.ctl.oidcLogin('/flags', out);
  assert.equal(out.location, '/login?sso=unavailable&redirect=%2Fflags', 'no provider host or message in the URL');
});

test('linking an identity ends on the account page, done or refused', async () => {
  const link = async (users: Row[], session?: string) => {
    const s = setup({ users, session });
    await s.ctl.oidcLinkStart({ principal: { kind: 'user', id: 'u1' } } as never, s.res());
    const back = s.res();
    await s.ctl.oidcCallback(s.req(), back);
    return { location: back.location, users: s.users };
  };
  const plain = () => alice({ passwordHash: 'x', oidcIssuer: null, oidcSubject: null });
  const done = await link([plain()], 'u1');
  assert.equal(done.location, '/account?sso=linked');
  assert.equal(done.users[0].oidcSubject, 'sub-alice');
  assert.equal((await link([plain(), alice({ id: 'u2', email: 'other@example.com' })], 'u1')).location, '/account?sso=already_linked');
  const signedOut = await link([plain()]);
  assert.equal(signedOut.location, '/account?sso=expired');
  assert.equal(signedOut.users[0].oidcSubject, null);
});

test('password login under enforced SSO answers ssoRequired before looking at the password (accounts opened by SSO have none)', async () => {
  const { auth } = setup({ ssoEnforced: true });
  const isSso = (e: unknown) => e instanceof ForbiddenException && (e.getResponse() as { ssoRequired?: boolean }).ssoRequired === true;
  await assert.rejects(auth.login('alice@example.com', 'anything', undefined, '192.0.2.1'), isSso);
  await assert.rejects(auth.login('nobody@example.com', 'anything', undefined, '192.0.2.1'), isSso, 'same answer for an unknown address: no account oracle');
});
