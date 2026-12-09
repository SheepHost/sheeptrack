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
