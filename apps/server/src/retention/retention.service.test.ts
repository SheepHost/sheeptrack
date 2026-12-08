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
