import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CohortsService } from './cohorts.service.js';

/** CohortsService over fakes: `failMembers` makes the member insert fail, `uids` is what a dynamic cohort evaluates to. */
function service(o: { failMembers?: boolean; uids?: string[] } = {}) {
  const deleted: string[] = [];
  const rows = new Map<string, { id: string; kind: string; definition: unknown }>();
  const tx = {
    cohort: {
      create: async (a: { data: { kind: string; definition: unknown } }) => { const r = { id: `c${rows.size + 1}`, ...a.data }; rows.set(r.id, r); return r; },
      findFirst: async (a: { where: { id: string } }) => rows.get(a.where.id) ?? null,
      update: async () => ({}),
      delete: async (a: { where: { id: string } }) => { rows.delete(a.where.id); deleted.push(a.where.id); },
    },
    $executeRaw: async () => { if (o.failMembers) throw new Error('insert failed'); return 0; },
  };
  const prisma = { withOrg: async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx) };
  const analytics = { scope: async () => ({}), store: { cohortUids: async () => o.uids ?? [] } };
  return { svc: new CohortsService(prisma as never, analytics as never), deleted, rows };
}

const definition = { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] } as never;

test('create: a static cohort whose members cannot be stored is removed, not left empty behind the error', async () => {
  const { svc, deleted, rows } = service({ failMembers: true });
  await assert.rejects(svc.create('org', 'p', { name: 'vip', kind: 'static', distinctIds: ['u1', 'u2'] }), /insert failed/);
  assert.deepEqual(deleted, ['c1']);
  assert.equal(rows.size, 0, 'a retry creates no duplicate');
});

test('create: a dynamic cohort that is too large is removed too', async () => {
  const { svc, deleted } = service({ uids: Array.from({ length: 100_001 }, (_, i) => `u${i}`) });
  await assert.rejects(svc.create('org', 'p', { name: 'all', kind: 'dynamic', definition }), /too large/);
  assert.deepEqual(deleted, ['c1']);
});

test('create: nothing is removed when it works, and an empty static cohort is a valid one', async () => {
  const ok = service();
  assert.equal((await ok.svc.create('org', 'p', { name: 'vip', kind: 'static', distinctIds: ['u1'] })).id, 'c1');
  assert.equal((await ok.svc.create('org', 'p', { name: 'empty', kind: 'static' })).id, 'c2');
  assert.equal((await ok.svc.create('org', 'p', { name: 'dyn', kind: 'dynamic', definition })).id, 'c3');
  assert.deepEqual(ok.deleted, []);
});

test('create: when the cleanup itself fails, the original error is the one reported', async () => {
  const { svc } = service({ failMembers: true });
  const failingDelete = svc as unknown as { prisma: { withOrg: (o: string, f: (t: Record<string, Record<string, unknown>>) => unknown) => unknown } };
  const real = failingDelete.prisma.withOrg;
  failingDelete.prisma.withOrg = (o, f) => real(o, (t) => f({ ...t, cohort: { ...t.cohort, delete: async () => { throw new Error('delete failed'); } } }));
  await assert.rejects(svc.create('org', 'p', { name: 'vip', kind: 'static', distinctIds: ['u1'] }), /insert failed/);
});
