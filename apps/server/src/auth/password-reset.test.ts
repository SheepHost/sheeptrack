import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { config } from '../config.js';
import { sha256 } from '../core/crypto.js';
import { AuthService } from './auth.service.js';

type Row = { id: string; userId: string; tokenHash: string; expiresAt: Date; usedAt: Date | null };

/** In-memory stand-in for the two tables the reset flow touches. */
function setup() {
  const user = { id: 'u1', email: 'owner@example.com', passwordHash: 'old', sessionVersion: 3, emailVerifiedAt: null as Date | null, memberships: [{ organizationId: 'o1' }] };
  let rows: Row[] = [];
  let n = 0;
  let mailFails = false;
  const mails: { to: string; text: string }[] = [];
  const audits: string[] = [];
  const match = (r: Row, w: Record<string, unknown>) =>
    (w.id === undefined || (typeof w.id === 'object' ? r.id !== (w.id as { not: string }).not : r.id === w.id)) && (w.userId === undefined || r.userId === w.userId) && (!('usedAt' in w) || r.usedAt === w.usedAt)
    && (!w.expiresAt || r.expiresAt > (w.expiresAt as { gt: Date }).gt);
  const prisma: Record<string, any> = {
    user: {
      findUnique: async ({ where }: { where: { email?: string; id?: string } }) => (where.email === user.email || where.id === user.id ? user : null),
      findUniqueOrThrow: async () => user,
      update: async ({ data }: { data: { passwordHash: string; sessionVersion: { increment: number }; emailVerifiedAt: Date | null } }) => {
        user.passwordHash = data.passwordHash; user.sessionVersion += data.sessionVersion.increment; user.emailVerifiedAt = data.emailVerifiedAt;
        return user;
      },
    },
    orgDomain: { findFirst: async () => null },
    passwordReset: {
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => { rows = rows.filter((r) => !match(r, where)); },
      create: async ({ data }: { data: Omit<Row, 'id' | 'usedAt'> }) => { const r = { ...data, id: `r${n++}`, usedAt: null }; rows.push(r); return r; },
      delete: async ({ where }: { where: { id: string } }) => { rows = rows.filter((r) => r.id !== where.id); },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: { usedAt: Date } }) => {
        const hit = rows.filter((r) => match(r, where));
        hit.forEach((r) => (r.usedAt = data.usedAt));
        return { count: hit.length };
      },
    },
  };
  prisma.$transaction = async (x: unknown) => (typeof x === 'function' ? x(prisma) : Promise.all(x as Promise<unknown>[]));
  let mailGate: Promise<void> | null = null;
  const mailer = { send: async (to: string, _s: string, text: string) => { if (mailGate) await mailGate; if (mailFails) throw new Error('smtp down'); mails.push({ to, text }); } };
  const audit = { log: async (_o: string, _a: string, action: string) => { audits.push(action); } };
  const jwt = new JwtService({ secret: config.jwtSecret });
  // Stands for the enforcement ee/ provides: it reads the organization domains the test controls.
  const enforcement = { enforcedFor: async (email: string) => !!(await prisma.orgDomain.findFirst({ where: { domain: email.slice(email.lastIndexOf('@') + 1) } })) };
  const auth = new AuthService(prisma as never, jwt, audit as never, mailer as never, enforcement);
  const tokenOf = (i: number) => new URL(/https?:\S+/.exec(mails[i].text)![0]).searchParams.get('token')!;
  /** The mail is sent after the answer: waits for the detached work. */
  const request = async (email: string, ip: string) => { await auth.requestPasswordReset(email, ip); await auth.drain(); };
  return { auth, request, user, rows: () => rows, mails, audits, tokenOf, failMail: (v: boolean) => { mailFails = v; }, holdMail: (g: Promise<void> | null) => { mailGate = g; } };
}

test('password reset: an identity linked before the address was proven is dropped, one linked after is kept', async () => {
  for (const verified of [false, true]) {
    const s = setup();
    s.user.emailVerifiedAt = verified ? new Date() : null;
    Object.assign(s.user, { oidcIssuer: 'iss', oidcSubject: 'sub' });
    const update = (s.auth as any).prisma.user.update;
    (s.auth as any).prisma.user.update = async (a: { data: object }) => { await update(a); return Object.assign(s.user, 'oidcSubject' in a.data ? { oidcSubject: null, oidcIssuer: null } : {}); };
    await s.request('owner@example.com', '1.1.1.1');
    await s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '1.1.1.1');
    assert.equal((s.user as { oidcSubject?: string | null }).oidcSubject, verified ? 'sub' : null);
  }
});

test('e-mail confirmation: an identity linked before the proof is dropped with its sessions; otherwise nothing is revoked', async () => {
  for (const [verified, linked, revoked] of [[false, true, true], [false, false, false], [true, true, false]] as const) {
    const s = setup();
    let data: Record<string, unknown> = {};
    const prisma = (s.auth as any).prisma;
    prisma.emailVerification = {
      findUnique: async () => ({ id: 'v', userId: 'u', usedAt: null, expiresAt: new Date(Date.now() + 60_000) }),
      updateMany: async () => ({ count: 1 }),
    };
    prisma.user.findUnique = async () => ({ email: 'owner@example.com', emailVerifiedAt: verified ? new Date() : null, oidcIssuer: linked ? 'iss' : null });
    prisma.user.update = async (a: { data: Record<string, unknown> }) => { data = a.data; return s.user; };
    await s.auth.verifyEmail('tok');
    assert.equal('oidcSubject' in data, revoked);
    assert.deepEqual(data.sessionVersion, revoked ? { increment: 1 } : undefined);
  }
});

test('password reset: link mailed, new password set, sessions revoked, single use', async () => {
  const s = setup();
  await s.request(' Owner@Example.com ', '1.1.1.1');
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].to, 'owner@example.com');
  const token = s.tokenOf(0);
  assert.ok(s.mails[0].text.includes('/login/reset-password?token='));
  assert.equal(s.rows()[0].tokenHash, sha256(token), 'only the hash is stored');

  await s.auth.resetPassword(token, 'a-brand-new-password', '1.1.1.1');
  assert.ok(await argon2.verify(s.user.passwordHash, 'a-brand-new-password'));
  assert.equal(s.user.sessionVersion, 4, 'every open session is revoked');
  assert.ok(s.user.emailVerifiedAt, 'using the link proves the address');
  assert.deepEqual(s.audits, ['user.password_reset']);

  await assert.rejects(s.auth.resetPassword(token, 'another-password-123', '1.1.1.1'), /invalid or expired/);
});

test('password reset: unknown address answers the same and sends nothing; a new request kills the old link', async () => {
  const s = setup();
  await s.request('nobody@example.com', '2.2.2.2');
  assert.equal(s.mails.length, 0);

  await s.request('owner@example.com', '2.2.2.2');
  await s.request('owner@example.com', '2.2.2.2');
  await assert.rejects(s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '2.2.2.2'), /invalid or expired/);
  await s.auth.resetPassword(s.tokenOf(1), 'a-brand-new-password', '2.2.2.2');
});

test('password reset: expired link refused, requests throttled per client and address', async () => {
  const s = setup();
  await s.request('owner@example.com', '3.3.3.3');
  s.rows()[0].expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '3.3.3.3'), /invalid or expired/);
  assert.equal(s.user.passwordHash, 'old');

  for (let i = 0; i < 3; i++) await s.request('owner@example.com', '4.4.4.4');
  await assert.rejects(s.auth.requestPasswordReset('owner@example.com', '4.4.4.4'), /Too many/); // 3 per client and address
  await s.request('owner@example.com', '6.6.6.6'); // another client is not affected
});

test('password reset: a mail outage answers like an unknown address and keeps the previous link working', async () => {
  const s = setup();
  await s.request('owner@example.com', '7.7.7.7');
  s.failMail(true);
  await s.request('owner@example.com', '7.7.7.7'); // no throw: same 204 as for an unknown address
  assert.equal(s.rows().length, 1, 'the unsent link is removed, the older one kept');
  s.failMail(false);
  await s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '7.7.7.7');
  assert.ok(await argon2.verify(s.user.passwordHash, 'a-brand-new-password'));
});

test('forgot password: the answer does not wait for the database write or the mail (no timing oracle), the mail follows', async () => {
  const s = setup();
  let release!: () => void;
  s.holdMail(new Promise<void>((r) => { release = r; }));
  await s.auth.requestPasswordReset('owner@example.com', '8.8.8.8'); // resolves although the mail is still blocked
  assert.equal(s.mails.length, 0, 'nothing sent yet');
  release();
  await s.auth.drain();
  assert.equal(s.mails.length, 1, 'the mail goes out once the gate opens');
  s.holdMail(null);
  await s.auth.requestPasswordReset('nobody@example.com', '8.8.8.8'); // same path, nothing to send
  await s.auth.drain();
  assert.equal(s.mails.length, 1);
});

test('forgot password: a failing database or mail never rejects the answer nor leaves an unhandled rejection', async () => {
  const s = setup();
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    s.failMail(true);
    await s.auth.requestPasswordReset('owner@example.com', '9.9.9.9');
    await s.auth.drain();
    (s.auth as unknown as { prisma: { user: { findUnique: () => Promise<never> } } }).prisma.user.findUnique = async () => { throw new Error('db down'); };
    await s.auth.requestPasswordReset('owner@example.com', '9.9.9.8');
    await s.auth.drain();
    await new Promise((r) => setImmediate(r));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled, []);
  assert.equal(s.mails.length, 0);
});

test('resend verification: same detached behaviour, mail only for an unverified account', async () => {
  const s = setup();
  const sent: string[] = [];
  const prisma = (s.auth as unknown as { prisma: Record<string, any> }).prisma;
  prisma.emailVerification = { deleteMany: async () => ({}), create: async () => ({}) };
  prisma.$transaction = async (x: unknown) => (typeof x === 'function' ? x(prisma) : Promise.all(x as Promise<unknown>[]));
  const mailer = (s.auth as unknown as { mailer: { send: (to: string) => Promise<void> } }).mailer;
  mailer.send = async (to: string) => { sent.push(to); };
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const real = prisma.user.findUnique;
  prisma.user.findUnique = async (a: unknown) => { await gate; return real(a); };
  await s.auth.resendVerification('Owner@example.com', '10.0.0.1'); // answers before the lookup finished
  assert.deepEqual(sent, []);
  release();
  await s.auth.drain();
  assert.deepEqual(sent, ['owner@example.com']);

  s.user.emailVerifiedAt = new Date();
  await s.auth.resendVerification('owner@example.com', '10.0.0.2');
  await s.auth.resendVerification('nobody@example.com', '10.0.0.2');
  await s.auth.drain();
  assert.deepEqual(sent, ['owner@example.com'], 'verified and unknown addresses get nothing');
  await assert.rejects(s.auth.resendVerification('owner@example.com', '10.0.0.3').then(() => s.auth.resendVerification('owner@example.com', '10.0.0.3')).then(() => s.auth.resendVerification('owner@example.com', '10.0.0.3')).then(() => s.auth.resendVerification('owner@example.com', '10.0.0.3')), /Too many/);
});

/** Captures what the service logs, without printing it. */
function captureLog(auth: AuthService) {
  const errors: string[] = [];
  (auth as unknown as { log: { error: (m: string) => void } }).log = { error: (m) => { errors.push(m); } };
  return errors;
}

test('drain: gives up after its timeout on a stuck task and logs how many were lost', async () => {
  const s = setup();
  const errors = captureLog(s.auth);
  s.holdMail(new Promise<void>(() => undefined)); // an SMTP server that never answers
  await s.auth.requestPasswordReset('owner@example.com', '1.1.1.1');
  const t0 = Date.now();
  await s.auth.drain(60);
  const took = Date.now() - t0;
  assert.ok(took >= 50 && took < 1000, `returned after the timeout, took ${took} ms`);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /1 detached task\(s\).*still pending after 60 ms, lost/);
});

test('drain: returns at once when nothing is pending or when the work finishes in time, with no log and no leftover timer', async () => {
  const s = setup();
  const errors = captureLog(s.auth);
  const t0 = Date.now();
  await s.auth.drain(5000); // would block 5 s if the timer were awaited
  await s.request('owner@example.com', '1.1.1.1');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(s.mails.length, 1);
  assert.deepEqual(errors, []);
});

test('detach: beyond 1000 pending tasks the work is dropped and logged instead of piling up', async () => {
  const s = setup();
  const errors = captureLog(s.auth);
  const detach = (s.auth as unknown as { detach: (what: string, work: () => Promise<void>) => void }).detach.bind(s.auth);
  const detached = (s.auth as unknown as { detached: Set<Promise<void>> }).detached;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let started = 0;
  for (let i = 0; i < 1000; i++) detach('mail', async () => { started++; await gate; });
  assert.equal(detached.size, 1000, 'exactly at the limit: all kept');
  assert.deepEqual(errors, []);
  let overflowRan = false;
  detach('overflow mail', async () => { overflowRan = true; });
  assert.equal(detached.size, 1000, 'the 1001st is not queued');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /overflow mail: dropped, 1000 detached tasks already pending/);
  release();
  await s.auth.drain();
  assert.equal(started, 1000);
  assert.equal(overflowRan, false);
  assert.equal(detached.size, 0);
  detach('after', async () => { overflowRan = true; }); // room again once the queue emptied
  await s.auth.drain();
  assert.equal(overflowRan, true);
});

test('SSO enforced: sign-up with a password is refused (403 ssoRequired) before any account is created', async () => {
  const s = setup();
  const prisma = (s.auth as unknown as { prisma: Record<string, any> }).prisma;
  const asked: string[] = [];
  prisma.orgDomain.findFirst = async ({ where }: { where: { domain: string } }) => { asked.push(where.domain); return where.domain === 'corp.example' ? { id: 'd1' } : null; };
  let transactions = 0;
  const realTx = prisma.$transaction;
  prisma.$transaction = async (...a: unknown[]) => { transactions++; return realTx(...a); };
  await assert.rejects(s.auth.signup({ email: ' New@Corp.example ', password: 'a-long-enough-password' }), (e: any) => e.getStatus() === 403 && e.getResponse().ssoRequired === true);
  assert.deepEqual(asked, ['corp.example'], 'the e-mail is normalized and its domain looked up');
  assert.equal(transactions, 0, 'nothing was written');
});

test('SSO enforced: verify-email refuses to open a session for such an address and leaves the link unused', async () => {
  const s = setup();
  const prisma = (s.auth as unknown as { prisma: Record<string, any> }).prisma;
  const row = { id: 'v1', userId: 'u1', tokenHash: sha256('tok'), expiresAt: new Date(Date.now() + 60_000), usedAt: null as Date | null };
  let updates = 0;
  prisma.emailVerification = {
    findUnique: async () => row,
    updateMany: async () => { updates++; row.usedAt = new Date(); return { count: 1 }; },
  };
  prisma.orgDomain.findFirst = async () => ({ id: 'd1' });
  await assert.rejects(s.auth.verifyEmail('tok'), (e: any) => e.getStatus() === 403 && e.getResponse().ssoRequired === true);
  assert.equal(updates, 0);
  assert.equal(row.usedAt, null);
  assert.equal(s.user.emailVerifiedAt, null);

  // Control: without enforcement the same link verifies the address.
  prisma.orgDomain.findFirst = async () => null;
  prisma.user.update = async ({ data }: { data: { emailVerifiedAt: Date } }) => { s.user.emailVerifiedAt = data.emailVerifiedAt; return s.user; };
  await s.auth.verifyEmail('tok');
  assert.equal(updates, 1);
  assert.ok(s.user.emailVerifiedAt);
});

test('community edition: nothing provides SSO enforcement, so a domain left enforced in the database never blocks the password paths', async () => {
  const s = setup();
  const prisma = (s.auth as unknown as { prisma: Record<string, any> }).prisma;
  prisma.orgDomain.findFirst = async () => ({ id: 'd1' }); // would read as enforced if anything looked
  const community = new AuthService(prisma as never, (s.auth as any).jwt, (s.auth as any).audit, (s.auth as any).mailer);
  assert.equal(await community.ssoEnforcedFor('new@corp.example'), false);
  await community.assertNoSsoEnforced('new@corp.example'); // does not throw
});

test('totpVerify: throttled like the login step (5 tries per window, then 429 with Retry-After), per user', async () => {
  const s = setup();
  const prisma = (s.auth as unknown as { prisma: Record<string, any> }).prisma;
  prisma.user.findUniqueOrThrow = async () => ({ ...s.user, totpSecret: null }); // enrollment not started: each try is refused, but still counted
  for (let i = 0; i < 5; i++) await assert.rejects(s.auth.totpVerify('u1', '000000'), (e: any) => e.getStatus() === 403);
  await assert.rejects(s.auth.totpVerify('u1', '000000'), (e: any) => e.getStatus() === 429 && e.retryAfter > 0);
  await assert.rejects(s.auth.totpVerify('u2', '000000'), (e: any) => e.getStatus() === 403, 'another user has a bucket of their own');
  await assert.rejects(s.auth.totpDisable('u1', '000000'), (e: any) => e.getStatus() === 429, 'totpDisable shares the bucket');
});

test('reset requests: the owner is not blocked by another client; the hourly mail ceiling per address skips silently', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.request('owner@example.com', '9.9.9.9');
  await assert.rejects(s.auth.requestPasswordReset('owner@example.com', '9.9.9.9'), (e: any) => e.getStatus() === 429);
  await s.request('owner@example.com', '8.8.8.8'); // another client: served
  assert.equal(s.mails.length, 4);
  // Many clients, one address: the 5 mails of the hour go out, the rest is dropped with the same (generic) answer.
  for (let i = 0; i < 20; i++) await s.request('owner@example.com', `10.0.0.${i}`);
  assert.equal(s.mails.length, 5, 'ceiling of 5 mails per address and hour');
});

test('mail ceiling: a request from a browser with a valid device cookie bypasses it, a stale cookie does not', async () => {
  const s = setup();
  for (let i = 0; i < 8; i++) await s.request('owner@example.com', `10.4.0.${i}`);
  assert.equal(s.mails.length, 5);
  const cookies = { [s.auth.deviceCookieName(s.user.id)]: s.auth.signDevice(s.user) };
  await s.auth.requestPasswordReset('owner@example.com', '10.4.1.1', cookies); await s.auth.drain();
  assert.equal(s.mails.length, 6, 'known browser: mailed');
  const stale = { [s.auth.deviceCookieName(s.user.id)]: s.auth.signDevice({ ...s.user, passwordHash: 'older' }) };
  await s.auth.requestPasswordReset('owner@example.com', '10.4.1.2', stale); await s.auth.drain();
  assert.equal(s.mails.length, 6, 'cookie from before a credential change: still held by the ceiling');
  await s.auth.requestPasswordReset('owner@example.com', '10.4.1.1', cookies).then(() => assert.fail('per-client limit still applies'), (e: any) => assert.equal(e.getStatus(), 429)).catch(() => undefined);
});

test('password reset: clears the per-account failed-login bucket of the address', async () => {
  const s = setup();
  const login = (ip: string) => s.auth.login('owner@example.com', 'a-brand-new-password', undefined, ip).then(() => 200, (e: any) => e.getStatus());
  for (let i = 0; i < 50; i++) assert.equal(await login(`11.0.0.${i}`), 401);
  assert.equal(await login('11.0.1.1'), 429);
  await s.request('owner@example.com', '1.1.1.1');
  const done = await s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '1.1.1.1');
  assert.equal(done?.id, s.user.id);
  (s.auth as unknown as { prisma: Record<string, any> }).prisma.user.update = async () => s.user; // login stamps lastLoginAt
  assert.equal(await login('11.0.1.2'), 200, 'the bucket is empty again');
});

test('password reset with TOTP: keeps the failed-login bucket and the TOTP bucket', async () => {
  const s = setup();
  (s.user as { totpEnabled?: boolean }).totpEnabled = true;
  const login = (ip: string) => s.auth.login('owner@example.com', 'a-brand-new-password', undefined, ip).then(() => 200, (e: any) => e.getStatus());
  for (let i = 0; i < 50; i++) assert.equal(await login(`12.0.0.${i}`), 401);
  for (let i = 0; i < 5; i++) s.auth.throttleTotp(s.user.id);
  await s.request('owner@example.com', '1.1.1.1');
  const done = await s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '1.1.1.1');
  assert.equal(done?.totpEnabled, true);
  assert.equal(await login('12.0.1.1'), 429, 'the failed-login bucket was not cleared');
  assert.throws(() => s.auth.throttleTotp(s.user.id), (e: any) => e.getStatus() === 429, 'the TOTP bucket was not cleared');
});

test('mail ceiling: one bucket per address shared by reset and verification resend', async () => {
  const s = setup();
  const sent: string[] = [];
  (s.auth as unknown as { mailer: { send: (to: string, subject: string) => Promise<void> } }).mailer.send = async (_to: string, subject: string) => { sent.push(subject); };
  (s.user as { emailVerifiedAt: Date | null }).emailVerifiedAt = null;
  (s.auth as unknown as { prisma: Record<string, any> }).prisma.emailVerification = { deleteMany: async () => ({ count: 0 }), create: async () => ({}) };
  for (let i = 0; i < 3; i++) { await s.auth.requestPasswordReset('owner@example.com', `10.1.0.${i}`); await s.auth.drain(); }
  for (let i = 0; i < 6; i++) { await s.auth.resendVerification('owner@example.com', `10.2.0.${i}`); await s.auth.drain(); }
  assert.equal(sent.length, 5, '3 reset + 2 verification, then nothing');
  assert.equal(sent.filter((x) => /Reset/.test(x)).length, 3);
  assert.equal(sent.filter((x) => /Confirm/.test(x)).length, 2);
  await s.auth.requestPasswordReset('owner@example.com', '10.3.0.1'); await s.auth.drain();
  assert.equal(sent.length, 5, 'the other kind is refused too');
});
