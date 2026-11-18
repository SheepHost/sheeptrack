import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import { ReplayService } from './replay.service.js';

const json = Buffer.from('{"distinct_id":"u1","events":[]}');
const service = (blob: Buffer) => new ReplayService(
  { withOrg: (_org: string, fn: (tx: unknown) => unknown) => fn({ replayChunk: { findUnique: async () => ({ s3Key: 'k' }) } }) } as unknown as PrismaService,
  { get: async () => blob } as unknown as S3Service,
);

test('chunkGzip returns valid gzip whether the store hands back the gzip blob or an already inflated one (RustFS)', async () => {
  for (const blob of [gzipSync(json), json]) {
    const gz = await service(blob).chunkGzip('o', 'p', 's', 0);
    assert.deepEqual(gunzipSync(gz), json);
  }
});

test('list: a numeric cursor above the int range is an Invalid cursor, not a database error', async () => {
  let queried = false;
  const svc = new ReplayService({ withOrg: async () => { queried = true; return []; } } as unknown as PrismaService, {} as S3Service);
  const cursor = (v: string) => Buffer.from(JSON.stringify([v, 's1'])).toString('base64url');
  await assert.rejects(svc.list('o', 'p', { sort: 'frustrationScore', cursor: cursor('9999999999') }), /Invalid cursor/);
  assert.equal(queried, false);
  await svc.list('o', 'p', { sort: 'frustrationScore', cursor: cursor('2147483647') });
  assert.equal(queried, true);
});
