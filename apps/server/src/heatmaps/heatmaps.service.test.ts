import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { NotFoundException } from '@nestjs/common';
import type { AnalyticsService } from '../analytics/analytics.service.js';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import { HeatmapsService } from './heatmaps.service.js';

const T = Date.parse('2026-11-18T10:00:00Z');
type Chunk = { seq: number; s3Key: string; firstTs: Date; hasFullSnapshot: boolean };

/** One replayed session with `chunks` (seq 0..n) and a page view at T + 1 s; `bodies` = what the store returns per key (Error = failure). */
function fixture(chunks: Chunk[], bodies: Record<string, unknown>) {
  const reads: string[] = [];
  let pageSessionCalls = 0;
  const analytics = {
    scope: async () => ({ orgId: 'o', projectId: 'p', tz: 'UTC' }),
    store: { pageSessions: async () => { pageSessionCalls++; return [{ sessionId: 's1', ts: new Date(T + 1000).toISOString(), path: '/pricing', href: 'https://x.test/pricing?a=1#h', until: null }]; } },
  } as unknown as AnalyticsService;
  const prisma = { withOrg: (_o: string, fn: (tx: unknown) => unknown) => fn({ replayChunk: { findMany: async () => chunks } }) } as unknown as PrismaService;
  const s3 = {
    bucket: 'b',
    client: { send: async (cmd: { input: { Key: string } }) => {
      const key = cmd.input.Key;
      reads.push(key);
      const body = bodies[key];
      if (body instanceof Error) throw body;
      return { Body: { transformToByteArray: async () => body as Buffer } };
    } },
  } as unknown as S3Service;
  return { svc: new HeatmapsService(prisma, analytics, s3), reads, pageSessionCalls: () => pageSessionCalls };
}
const snapBody = (ts: number, type = 2) => gzipSync(JSON.stringify({ events: [{ type: 4, timestamp: ts }, { type, timestamp: ts + 5 }] }));
const chunk = (seq: number, offsetMs: number, flag: boolean): Chunk => ({ seq, s3Key: `k${seq}`, firstTs: new Date(T + offsetMs), hasFullSnapshot: flag });

test('snapshot: only the chunks flagged as checkpoints are downloaded', async () => {
  const f = fixture(
    [chunk(0, -5000, true), chunk(1, -3000, false), chunk(2, -2000, false), chunk(3, -1000, false), chunk(4, 500, false)],
    { k0: snapBody(T - 5000), k1: snapBody(T - 3000), k2: snapBody(T - 2000), k3: snapBody(T - 1000), k4: snapBody(T + 500) });
  const r = await f.svc.snapshot('o', 'p', '/pricing', 'desktop');
  assert.deepEqual(f.reads, ['k0'], 'unflagged chunks are never read');
  assert.equal(r.seq, 0);
  assert.equal(r.showSeq, 4, 'showSeq still comes from the whole chunk list (the page is shown after the last chunk started before it)');
  assert.equal(r.href, 'https://x.test/pricing', 'query and fragment dropped');
});

test('snapshot: a flagged chunk without a FullSnapshot is skipped for the next one; nothing found is a 404', async () => {
  const f = fixture([chunk(0, -5000, true), chunk(1, -1000, true)], { k0: snapBody(T - 5000), k1: snapBody(T - 1000, 3) });
  assert.equal((await f.svc.snapshot('o', 'p', '/pricing')).seq, 0);
  assert.deepEqual(f.reads, ['k1', 'k0'], 'newest checkpoint first, then the older one');
  const none = fixture([chunk(0, -5000, false), chunk(1, -1000, false)], {});
  await assert.rejects(none.svc.snapshot('o', 'p', '/pricing'), NotFoundException);
  assert.deepEqual(none.reads, []);
});

test('snapshot: the result is reused for the TTL, per page and per device, and not shared across them', async () => {
  const f = fixture([chunk(0, -5000, true)], { k0: snapBody(T - 5000) });
  const a = await f.svc.snapshot('o', 'p', '/pricing', 'desktop');
  assert.deepEqual(await f.svc.snapshot('o', 'p', '/pricing/', 'desktop'), a, '"/pricing/" is the same page');
  assert.equal(f.pageSessionCalls(), 1);
  assert.deepEqual(f.reads, ['k0'], 'one download for two requests');
  await f.svc.snapshot('o', 'p', '/pricing', 'mobile');
  await f.svc.snapshot('o', 'p', '/pricing');
  await f.svc.snapshot('o', 'other-project', '/pricing', 'desktop');
  assert.equal(f.pageSessionCalls(), 4, 'device, no device and project are part of the key');
});

test('snapshot: nothing found is not remembered: a replay that has just arrived is found at once, and so is a chunk readable again', async () => {
  const bodies: Record<string, unknown> = { k0: new Error('S3 down') };
  const f = fixture([chunk(0, -5000, true)], bodies);
  await assert.rejects(f.svc.snapshot('o', 'p', '/pricing'), NotFoundException);
  bodies.k0 = snapBody(T - 5000, 3); // readable, but no FullSnapshot in it
  await assert.rejects(f.svc.snapshot('o', 'p', '/pricing'), NotFoundException);
  bodies.k0 = snapBody(T - 5000);
  assert.equal((await f.svc.snapshot('o', 'p', '/pricing')).seq, 0);
  assert.equal(f.pageSessionCalls(), 3, 'every attempt looked again');
});

test('snapshot: the cache is per organization: another organization asking for the same project and page gets no entry of the first', async () => {
  const f = fixture([chunk(0, -5000, true)], { k0: snapBody(T - 5000) });
  await f.svc.snapshot('org-a', 'p', '/pricing', 'desktop');
  await f.svc.snapshot('org-a', 'p', '/pricing', 'desktop');
  assert.equal(f.pageSessionCalls(), 1);
  await f.svc.snapshot('org-b', 'p', '/pricing', 'desktop');
  assert.equal(f.pageSessionCalls(), 2, 'a hit for another organization would skip the scope check');
});
