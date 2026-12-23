import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { sha256 } from '../core/crypto.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { OrgsController } from './orgs.controller.js';

function setup(opts: { session?: unknown; mail?: boolean; throttled?: boolean; invitation?: Record<string, unknown> | null } = {}) {
  const inv = { id: 'i1', email: 'invitee@example.com', organizationId: 'o1', role: 'member', tokenHash: sha256('tok'), acceptedAt: null as Date | null, expiresAt: new Date(Date.now() + 60_000), organization: { name: 'Acme' }, ...opts.invitation };
  const mails: Array<{ to: string; subject: string; text: string }> = [];
  const written: string[] = [];
  const audits: Array<{ action: string; target?: string; metadata?: unknown }> = [];
  const apiKeyUpdates: number[] = [];
  let revoked = 0;
  const tx = {
    projectMember: { deleteMany: async () => ({ count: 0 }) },
    membership: { delete: async () => { written.push('membership.delete'); }, findUnique: async () => null },
    shareLink: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    reportExternalRecipient: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    $queryRaw: async () => [{ before: null }], $executeRaw: async () => 1,
    apiKey: { findMany: async () => Array.from({ length: revoked }, (_, i) => ({ id: `k${i}`, projectId: 'p1' })), updateMany: async () => { apiKeyUpdates.push(revoked); return { count: revoked }; } },
    invitation: {
      deleteMany: async () => ({ count: 0 }),
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }: { data: object }) => ({ ...inv, ...data, id: 'i2' }),
      updateMany: async () => { written.push('invitation.updateMany'); return { count: 1 }; },
    },
  };
  const prisma = {
    invitation: {
      findUnique: async () => (opts.invitation === null ? null : inv),
      findFirst: async () => inv,
      findMany: async () => [],
      create: async ({ data }: { data: object }) => ({ ...inv, ...data, id: 'i2' }),
      updateMany: async () => { written.push('invitation.updateMany'); return { count: 1 }; },
    },
    user: {
      findUniqueOrThrow: async () => { written.push('user.read'); return { id: 'u1', email: inv.email }; },
      findUnique: async ({ where }: { where: { id?: string } }) => (where.id === 'admin' ? { name: 'Zoé', email: 'zoe@example.com', language: 'fr' } : null),
      create: async () => { written.push('user.create'); return { id: 'new' }; },
    },
    // `invite` looks for a member by e-mail: nobody has the invited address yet
    membership: { findFirst: async ({ where }: { where: { user?: unknown } }) => (where.user ? null : { role: 'member' }), findUnique: async () => null, upsert: async () => { written.push('membership.upsert'); } },
    $transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
  };
  const audit = { log: async (_o: string, _a: unknown, action: string, target?: string, metadata?: unknown) => { audits.push({ action, target, metadata }); } };
  const mailer = { configured: opts.mail ?? true, send: async (to: string, subject: string, text: string) => { mails.push({ to, subject, text }); } };
  const auth = {
    throttle: () => { if (opts.throttled) throw new TooManyRequestsException(1, 'Too many requests'); },
    authenticate: async () => opts.session ?? null,
    csrfOk: () => true,
    assertNoSsoEnforced: async () => undefined,
    issueSession: async () => { written.push('session'); },
    me: async () => ({}),
  };
  const ctl = new OrgsController(prisma as never, audit as never, {} as never, mailer as never, auth as never, { assertSeatFree: async () => { written.push('seat.check'); }, withSeat: async (_o: string, _opts: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(prisma) } as never, { of: async () => null } as never);
  return { ctl, inv, mails, written, audits, apiKeyUpdates, setRevoked: (n: number) => { revoked = n; } };
}
const req = { ip: '192.0.2.1' } as Request;
const admin = { role: 'admin', principal: { kind: 'user', id: 'admin' } } as never;
const res = {} as Response;

test('accepting an invitation during a support session is refused (403) and writes nothing', async () => {
  const s = setup({ session: { kind: 'user', id: 'u1', orgId: 'o9', support: { operatorId: 'op', expiresAt: Date.now() + 60_000 } } });
  await assert.rejects(s.ctl.accept({ token: 'tok' } as never, req, res), (e: any) => e.getStatus() === 403 && /support session/.test(e.message));
  assert.deepEqual(s.written, [], 'no read of the user, no membership, no session');
  assert.deepEqual(s.audits, []);
});

test('accepting an invitation with a normal session still works (control)', async () => {
  const s = setup({ session: { kind: 'user', id: 'u1', orgId: 'o9' } });
  await s.ctl.accept({ token: 'tok' } as never, req, res);
  assert.deepEqual(s.written, ['user.read', 'seat.check', 'invitation.updateMany', 'membership.upsert', 'session']);
  assert.equal(s.audits[0].action, 'invitation.accept');
});

test('member.remove audit carries the number of API keys revoked with the member', async () => {
  for (const n of [0, 1, 3]) {
    const s = setup();
    s.setRevoked(n);
    await s.ctl.removeMember({ role: 'admin', principal: 'user:admin' } as never, 'o1', 'u2');
    assert.equal(s.audits.length, 1);
    assert.equal(s.audits[0].action, 'member.remove');
    assert.equal(s.audits[0].target, 'u2');
    assert.deepEqual(s.audits[0].metadata, { revokedApiKeys: n, revoked: { apiKeys: n, shareLinks: 0, invitations: 0, reportRecipients: 0 } });
  }
});

test('invite and resend: with a mail server the link is only in the mail, in the language of the inviter when the invitee is unknown', async () => {
  const s = setup({ mail: true });
  const created = await s.ctl.invite(admin, 'o1', { email: 'New@Example.com', role: 'member' });
  const resent = await s.ctl.resendInvitation(admin, 'o1', 'i1');
  for (const r of [created, resent]) assert.ok(!('link' in r) && !JSON.stringify(r).includes('/invitation/'));
  assert.equal(s.mails.length, 2);
  assert.equal(s.mails[0].to, 'new@example.com');
  assert.match(s.mails[0].text, /Zoé vous invite à rejoindre l'organisation « Acme » sur SheepTrack en tant que membre\./);
});

test('invite and resend: without a mail server the answer carries the link that was just created', async () => {
  const s = setup({ mail: false });
  const created = await s.ctl.invite(admin, 'o1', { email: 'new@example.com', role: 'viewer' });
  const resent = await s.ctl.resendInvitation(admin, 'o1', 'i1');
  for (const [i, r] of [created, resent].entries()) {
    assert.match(r.link!, /^https?:\/\/[^/]+\/invitation\/[\w-]{40,}$/);
    assert.ok(s.mails[i].text.includes(r.link!), 'the same link as the message');
  }
  assert.notEqual(created.link, resent.link);
});

test('public invitation: organization, address and state only; unknown token 404; same limit as accept', async () => {
  const read = (invitation?: Record<string, unknown> | null) => setup({ invitation }).ctl.invitation('tok', req);
  assert.deepEqual(await read(), { organization: 'Acme', email: 'invitee@example.com', state: 'open' });
  assert.equal((await read({ expiresAt: new Date(Date.now() - 1) })).state, 'expired');
  assert.equal((await read({ acceptedAt: new Date(), expiresAt: new Date(Date.now() - 1) })).state, 'accepted');
  await assert.rejects(read(null), (e: any) => e.getStatus() === 404);
  const full = setup({ throttled: true });
  await assert.rejects(full.ctl.invitation('tok', req), (e: any) => e.getStatus() === 429);
  await assert.rejects(full.ctl.accept({ token: 'tok' } as never, req, res), (e: any) => e.getStatus() === 429);
});
