import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PurgeService } from './purge.service.js';

test('deleteOrganization: the events go by batches (one DELETE over a big organization outlives the transaction timeout), before the organization row', async () => {
  const calls: string[] = [];
  const prisma = {
    deleteBatched: async (org: string, table: string, key: string, where: { sql: string; values: unknown[] }) => {
      calls.push(`batched:${org}:${table}:${key}:${where.sql.trim()}:${where.values.join(',')}`);
      return 0;
    },
    withOrg: async (org: string, fn: (tx: unknown) => Promise<unknown>, options?: { timeout?: number }) => {
      calls.push(`withOrg:${org}:${options?.timeout ?? 'default'}`);
      return fn({ $executeRaw: async () => { calls.push('tail-delete'); return 0; } });
    },
    organization: { delete: async () => { calls.push('org-delete'); } },
  };
  const s3 = { deletePrefix: async (p: string) => { calls.push(`s3:${p}`); } };
  const billing = { cancelSubscription: async () => { calls.push('billing'); } };
  await new PurgeService(prisma as never, s3 as never, billing as never).deleteOrganization('org-1');
  assert.deepEqual(calls.filter((c) => !c.startsWith('s3:')), [
    'billing',
    'batched:org-1:events:project_id, ts, id:organization_id = ?::uuid:org-1',
    'withOrg:org-1:default', 'tail-delete', // only what was ingested while the batches ran
    'org-delete',
  ]);
});
