import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CohortsService } from './cohorts.service.js';

/** CohortsService over fakes: `failMembers` makes the member insert fail, `uids` is what a dynamic cohort evaluates to. */
function service(o: { failMembers?: boolean; uids?: string[] } = {}) {
  const deleted: string[] = [];
  const updates: Record<string, unknown>[] = [];
  const rows = new Map<string, { id: string; kind: string; definition: unknown }>();
  const tx = {
    cohort: {
      create: async (a: { data: { kind: string; definition: unknown } }) => { const r = { id: `c${rows.size + 1}`, ...a.data }; rows.set(r.id, r); return r; },
      findFirst: async (a: { where: { id: string } }) => rows.get(a.where.id) ?? null,
      update: async (a: { where: { id: string }; data: Record<string, unknown> }) => { updates.push(a.data); return {}; },
      delete: async (a: { where: { id: string } }) => { rows.delete(a.where.id); deleted.push(a.where.id); },
    },
    cohortMember: { count: async () => (o.uids ?? []).length },
    $executeRaw: async () => { if (o.failMembers) throw new Error('insert failed'); return 0; },
  };
  const prisma = { withOrg: async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx) };
  const analytics = { scope: async () => ({}), store: { cohortUids: async () => o.uids ?? [] } };
  return { svc: new CohortsService(prisma as never, analytics as never, { log: async () => undefined } as never), deleted, rows, updates };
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

test('get: carries the number of members, like the list', async () => {
  const s = service({ uids: ['u1', 'u2'] });
  s.rows.set('c1', { id: 'c1', kind: 'static', definition: {} });
  assert.equal((await s.svc.get('org', 'p', 'c1')).memberCount, 2);
});

test('create: when the cleanup itself fails, the original error is the one reported', async () => {
  const { svc } = service({ failMembers: true });
  const failingDelete = svc as unknown as { prisma: { withOrg: (o: string, f: (t: Record<string, Record<string, unknown>>) => unknown) => unknown } };
  const real = failingDelete.prisma.withOrg;
  failingDelete.prisma.withOrg = (o, f) => real(o, (t) => f({ ...t, cohort: { ...t.cohort, delete: async () => { throw new Error('delete failed'); } } }));
  await assert.rejects(svc.create('org', 'p', { name: 'vip', kind: 'static', distinctIds: ['u1'] }), /insert failed/);
});

test('update: a definition that cannot be evaluated or is too large is refused before anything is written', async () => {
  const big = service({ uids: Array.from({ length: 100_001 }, (_, i) => `u${i}`) });
  big.rows.set('c9', { id: 'c9', kind: 'dynamic', definition: {} });
  await assert.rejects(big.svc.update('org', 'p', 'c9', { name: 'renamed', definition }), /too large/);
  assert.deepEqual(big.updates, [], 'neither the name nor the definition nor the computation date is saved');
  const ok = service({ uids: ['u1'] });
  ok.rows.set('c9', { id: 'c9', kind: 'dynamic', definition: {} });
  await ok.svc.update('org', 'p', 'c9', { name: 'renamed', definition });
  assert.equal(ok.updates.length, 2, 'rules and members are written together');
  assert.equal(ok.updates[0].name, 'renamed');
  // a rename alone does not evaluate the rules
  const rename = service({ uids: Array.from({ length: 100_001 }, (_, i) => `u${i}`) });
  rename.rows.set('c9', { id: 'c9', kind: 'dynamic', definition: {} });
  await rename.svc.update('org', 'p', 'c9', { name: 'x' });
  assert.equal(rename.updates.length, 1);
});
