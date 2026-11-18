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
  const mailer = { send: async (to: string, _s: string, text: string) => { if (mailFails) throw new Error('smtp down'); mails.push({ to, text }); } };
  const audit = { log: async (_o: string, _a: string, action: string) => { audits.push(action); } };
  const jwt = new JwtService({ secret: config.jwtSecret });
  const auth = new AuthService(prisma as never, jwt, audit as never, mailer as never);
  const tokenOf = (i: number) => new URL(/https?:\S+/.exec(mails[i].text)![0]).searchParams.get('token')!;
  return { auth, user, rows: () => rows, mails, audits, tokenOf, failMail: (v: boolean) => { mailFails = v; } };
}

test('password reset: link mailed, new password set, sessions revoked, single use', async () => {
  const s = setup();
  await s.auth.requestPasswordReset(' Owner@Example.com ', '1.1.1.1');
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
  await s.auth.requestPasswordReset('nobody@example.com', '2.2.2.2');
  assert.equal(s.mails.length, 0);

  await s.auth.requestPasswordReset('owner@example.com', '2.2.2.2');
  await s.auth.requestPasswordReset('owner@example.com', '2.2.2.2');
  await assert.rejects(s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '2.2.2.2'), /invalid or expired/);
  await s.auth.resetPassword(s.tokenOf(1), 'a-brand-new-password', '2.2.2.2');
});

test('password reset: expired link refused, requests throttled per address', async () => {
  const s = setup();
  await s.auth.requestPasswordReset('owner@example.com', '3.3.3.3');
  s.rows()[0].expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '3.3.3.3'), /invalid or expired/);
  assert.equal(s.user.passwordHash, 'old');

  await s.auth.requestPasswordReset('owner@example.com', '4.4.4.4');
  await s.auth.requestPasswordReset('owner@example.com', '5.5.5.5');
  await assert.rejects(s.auth.requestPasswordReset('owner@example.com', '6.6.6.6'), /Too many/);
});

test('password reset: a mail outage answers like an unknown address and keeps the previous link working', async () => {
  const s = setup();
  await s.auth.requestPasswordReset('owner@example.com', '7.7.7.7');
  s.failMail(true);
  await s.auth.requestPasswordReset('owner@example.com', '7.7.7.7'); // no throw: same 204 as for an unknown address
  assert.equal(s.rows().length, 1, 'the unsent link is removed, the older one kept');
  s.failMail(false);
  await s.auth.resetPassword(s.tokenOf(0), 'a-brand-new-password', '7.7.7.7');
  assert.ok(await argon2.verify(s.user.passwordHash, 'a-brand-new-password'));
});
