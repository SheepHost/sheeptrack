import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Logger } from '@nestjs/common';
import { RetentionService } from './retention.service.js';

Logger.overrideLogger(false);

/** Two projects, the first of which always fails: the second must be purged anyway. */
function fixture() {
  const calls: string[] = [];
  const projects = [
    { id: 'p-bad', organizationId: 'o-bad', retentionEventsDays: 30, retentionReplayDays: 30 },
    { id: 'p-good', organizationId: 'o-good', retentionEventsDays: 30, retentionReplayDays: 30 },
  ];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => (strings[0].includes('consent_configs') ? [{ days: 0 }] : []),
    $executeRaw: async (strings: TemplateStringsArray) => { calls.push(`exec:${strings[0].trim().split(' ').slice(0, 3).join(' ')}`); return 0; },
  };
  const prisma = {
    project: { findMany: async () => projects },
    deleteBatched: async (org: string, table: string) => { calls.push(`${org}:${table}`); if (org === 'o-bad') throw new Error('boom'); return 0; },
    withOrg: async (org: string, fn: (t: typeof tx) => Promise<unknown>) => { calls.push(`withOrg:${org}`); if (org === 'o-bad') throw new Error('boom'); return fn(tx); },
  };
  return { calls, svc: new RetentionService(prisma as never, {} as never, {} as never, { has: async () => true, assert: async () => {} }) };
}

test('purgeEvents: a project whose purge fails does not stop the ones after it', async () => {
  const { calls, svc } = fixture();
  await svc.purgeEvents();
  assert.deepEqual(calls, ['o-bad:events', 'o-good:events', 'o-good:sessions']);
});

test('purgeReplay: a project whose purge fails does not stop the ones after it', async () => {
  const { calls, svc } = fixture();
  await svc.purgeReplay();
  assert.deepEqual(calls, ['withOrg:o-bad', 'withOrg:o-good']);
});

test('purgeHeatmaps: a project whose purge fails does not stop the ones after it', async () => {
  const { calls, svc } = fixture();
  await svc.purgeHeatmaps();
  assert.deepEqual(calls, ['withOrg:o-bad', 'withOrg:o-good', 'exec:DELETE FROM heatmap_aggregates']);
});

test('purgeConsentLogs: a project whose purge fails does not stop the ones after it', async () => {
  const { calls, svc } = fixture();
  await svc.purgeConsentLogs();
  assert.deepEqual(calls, ['withOrg:o-bad', 'withOrg:o-good', 'exec:DELETE FROM consent_logs']);
});

test('purgePersonalData: a project whose purge fails does not stop the ones after it', async () => {
  const { calls, svc } = fixture();
  await svc.purgePersonalData();
  assert.deepEqual(calls, ['withOrg:o-bad', 'withOrg:o-good', 'withOrg:o-good', 'exec:DELETE FROM identity_links', 'withOrg:o-good', 'exec:DELETE FROM issues', 'withOrg:o-good', 'exec:DELETE FROM replay_ai_summaries']);
});

test('projects are read page by page (keyset on id), not all at once', async () => {
  const all = Array.from({ length: 450 }, (_, i) => ({ id: `p${String(i).padStart(4, '0')}`, organizationId: 'o', retentionEventsDays: 30, retentionReplayDays: 30, retentionReplayExtendedDays: null, retentionReplayExtendedLostAt: null }));
  const queries: { take: number; after?: string }[] = [];
  const seen: string[] = [];
  const prisma = {
    project: { findMany: async (a: { take: number; where?: { id: { gt: string } } }) => {
      queries.push({ take: a.take, after: a.where?.id.gt });
      return all.filter((p) => !a.where || p.id > a.where.id.gt).slice(0, a.take);
    } },
    deleteBatched: async (_o: string, _t: string, _k: string, where: { values: unknown[] }) => { seen.push(String(where.values[0])); return 0; },
  };
  await new RetentionService(prisma as never, {} as never, {} as never, { has: async () => true, assert: async () => {} }).purgeEvents();
  assert.deepEqual(queries.map((q) => q.take), [200, 200, 200]);
  assert.equal(queries[1].after, 'p0199');
  assert.equal(new Set(seen).size, 450, 'every project is visited exactly once');
});

test('projects: an exact multiple of the page size ends on an empty page, no endless loop', async () => {
  const all = Array.from({ length: 200 }, (_, i) => ({ id: `p${String(i).padStart(4, '0')}`, organizationId: 'o', retentionEventsDays: 30, retentionReplayDays: 30, retentionReplayExtendedDays: null, retentionReplayExtendedLostAt: null }));
  let calls = 0;
  const prisma = { project: { findMany: async (a: { take: number; where?: { id: { gt: string } } }) => { calls++; return all.filter((p) => !a.where || p.id > a.where.id.gt).slice(0, a.take); } }, deleteBatched: async () => 0 };
  await new RetentionService(prisma as never, {} as never, {} as never, { has: async () => true, assert: async () => {} }).purgeEvents();
  assert.equal(calls, 2);
});

test('deleteDueOrganizations: pages through the due organizations, a failing one does not stop or loop', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({ id: `o${String(i).padStart(4, '0')}` }));
  const prisma = { organization: { findMany: async (a: { take: number; where: { id?: { gt: string } } }) => all.filter((o) => !a.where.id || o.id > a.where.id.gt).slice(0, a.take) } };
  const deleted: string[] = [];
  const purge = { deleteOrganization: async (id: string) => { if (id === 'o0005') throw new Error('boom'); deleted.push(id); } };
  const n = await new RetentionService(prisma as never, {} as never, purge as never, { has: async () => true, assert: async () => {} }).deleteDueOrganizations();
  assert.equal(n, 250);
  assert.equal(deleted.length, 249);
});

/** purgeAuditLog with a fake database: which organizations are cut, and to which date. */
function auditFixture(policy?: { daysFor(orgId: string): Promise<number> }) {
  const deletes: { org: string; table: string; cutoffDays: number }[] = [];
  const now = new Date('2026-12-10T00:00:00Z');
  const prisma = {
    organization: { findMany: async () => [{ id: 'o-a' }, { id: 'o-b' }, { id: 'o-c' }] },
    deleteBatched: async (org: string, table: string, _key: string, where: { values: unknown[] }) => {
      const cutoff = where.values.find((v) => v instanceof Date) as Date;
      deletes.push({ org, table, cutoffDays: Math.round((now.getTime() - cutoff.getTime()) / 86_400_000) });
      return 3;
    },
  };
  return { deletes, now, svc: new RetentionService(prisma as never, {} as never, {} as never, {} as never, policy) };
}

test('purgeAuditLog: without an edition every organization gets the base duration', async () => {
  const { deletes, svc, now } = auditFixture();
  assert.equal(await svc.purgeAuditLog(now), 9);
  assert.deepEqual(deletes.map((d) => [d.org, d.table, d.cutoffDays]), [['o-a', 'audit_log', 365], ['o-b', 'audit_log', 365], ['o-c', 'audit_log', 365]]);
});

test('purgeAuditLog: the policy decides per organization, 0 keeps everything, a failing check skips only that organization', async () => {
  const { deletes, svc, now } = auditFixture({ daysFor: async (o) => { if (o === 'o-b') throw new Error('billing down'); return o === 'o-a' ? 1825 : 0; } });
  assert.equal(await svc.purgeAuditLog(now), 3);
  assert.deepEqual(deletes.map((d) => [d.org, d.cutoffDays]), [['o-a', 1825]]);
});
