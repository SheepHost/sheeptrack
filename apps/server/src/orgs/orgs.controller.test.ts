import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { sha256 } from '../core/crypto.js';
import { OrgsController } from './orgs.controller.js';

function setup(opts: { session?: unknown } = {}) {
  const inv = { id: 'i1', email: 'invitee@example.com', organizationId: 'o1', role: 'member', tokenHash: sha256('tok'), acceptedAt: null as Date | null, expiresAt: new Date(Date.now() + 60_000) };
  const written: string[] = [];
  const audits: Array<{ action: string; target?: string; metadata?: unknown }> = [];
  const apiKeyUpdates: number[] = [];
  let revoked = 0;
  const tx = {
    projectMember: { deleteMany: async () => ({ count: 0 }) },
    membership: { delete: async () => { written.push('membership.delete'); }, findUnique: async () => null },
    shareLink: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    apiKey: { findMany: async () => Array.from({ length: revoked }, (_, i) => ({ id: `k${i}`, projectId: 'p1' })), updateMany: async () => { apiKeyUpdates.push(revoked); return { count: revoked }; } },
    invitation: { deleteMany: async () => ({ count: 0 }) },
  };
  const prisma = {
    invitation: {
      findUnique: async () => inv,
      updateMany: async () => { written.push('invitation.updateMany'); return { count: 1 }; },
    },
    user: {
      findUniqueOrThrow: async () => { written.push('user.read'); return { id: 'u1', email: inv.email }; },
      findUnique: async () => null,
      create: async () => { written.push('user.create'); return { id: 'new' }; },
    },
    membership: { findFirst: async () => ({ role: 'member' }), findUnique: async () => null, upsert: async () => { written.push('membership.upsert'); } },
    $transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx),
  };
  const audit = { log: async (_o: string, _a: unknown, action: string, target?: string, metadata?: unknown) => { audits.push({ action, target, metadata }); } };
  const auth = {
    authenticate: async () => opts.session ?? null,
    csrfOk: () => true,
    assertNoSsoEnforced: async () => undefined,
    issueSession: async () => { written.push('session'); },
    me: async () => ({}),
  };
  const ctl = new OrgsController(prisma as never, audit as never, {} as never, {} as never, auth as never, { assertSeatFree: async () => { written.push('seat.check'); }, withSeat: async (_o: string, _opts: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(prisma) } as never, { of: async () => null } as never);
  return { ctl, written, audits, apiKeyUpdates, setRevoked: (n: number) => { revoked = n; } };
}
const req = {} as Request;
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
    assert.deepEqual(s.audits[0].metadata, { revokedApiKeys: n, revoked: { apiKeys: n, shareLinks: 0, invitations: 0 } });
  }
});
