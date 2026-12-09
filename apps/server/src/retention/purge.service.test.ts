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
      return fn({
        $executeRaw: async () => { calls.push('tail-delete'); return 0; },
        project: { findMany: async () => { calls.push('list-projects'); return [{ id: 'p1', publicKey: 'pk_a', previousPublicKey: 'pk_old' }, { id: 'p2', publicKey: 'pk_b', previousPublicKey: null }]; } },
      });
    },
    organization: { delete: async () => { calls.push('org-delete'); } },
  };
  const s3 = { deletePrefix: async (p: string) => { calls.push(`s3:${p}`); } };
  const billing = { cancelSubscription: async () => { calls.push('billing'); } };
  const ingest = { forgetKeys: (...k: unknown[]) => { calls.push(`forget:${k.join(',')}`); }, invalidate: (id: string) => { calls.push(`invalidate:${id}`); } };
  await new PurgeService(prisma as never, s3 as never, billing as never, ingest as never).deleteOrganization('org-1');
  assert.deepEqual(calls.filter((c) => !c.startsWith('s3:')), [
    'billing',
    'withOrg:org-1:default', 'list-projects', // keys of its projects, read before the rows go
    'batched:org-1:events:project_id, ts, id:organization_id = ?::uuid:org-1',
    'withOrg:org-1:default', 'tail-delete', // only what was ingested while the batches ran
    'org-delete',
    'forget:pk_a,pk_old', 'invalidate:p1', 'forget:pk_b,', 'invalidate:p2', // once the organization is gone, its keys stop working at once
  ]);
});
