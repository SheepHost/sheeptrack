import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import { MAX_TIMELINE_EVENTS, ReplayService } from './replay.service.js';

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

// ---- detail: long sessions keep their end ----

const SESSION = { id: 's1', distinct_id: 'u1', environment: 'prod', started_at: new Date(0), ended_at: new Date(10_000_000), duration_ms: 10_000_000, entry_url: null, platform: 'web', os: null, app_version: null, country: null,
  error_count: 0, has_replay: true, bytes: 0n, rage_clicks: 0, dead_clicks: 0, error_clicks: 0, frustration_score: 0 };
/** `total` events e0..e(total-1), one per second; the fake database answers the three kinds of query of detail(). */
function detailService(total: number, insertedAfterFirstRead = 0) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `e${i}`, ts: new Date(i * 1000), name: 'x', distinct_id: 'u1', props: {} }));
  let reads = 0;
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join('?');
      const limit = Number(values[values.length - 1]);
      if (q.includes('FROM sessions')) return [SESSION];
      if (q.includes('count(*)')) return [{ n: total + insertedAfterFirstRead }];
      if (q.includes('ORDER BY ts DESC')) return [...all].reverse().slice(0, limit);
      reads++;
      return all.slice(0, limit);
    },
  };
  const svc = new ReplayService({ withOrg: (_o: string, fn: (t: unknown) => unknown) => fn(tx) } as unknown as PrismaService, {} as S3Service);
  return { svc, reads: () => reads };
}

test('detail: a session within the limit is returned whole', async () => {
  for (const total of [0, 1, MAX_TIMELINE_EVENTS]) {
    const { svc } = detailService(total);
    const d = await svc.detail('o', 'p', 's1');
    assert.equal(d.events.length, total);
    assert.deepEqual([d.truncated, d.totalEvents, d.omitted], [false, total, null], `${total} events`);
  }
});

test('detail: past the limit the first and the last events are kept, in order, and the cut is reported', async () => {
  for (const total of [MAX_TIMELINE_EVENTS + 1, MAX_TIMELINE_EVENTS + 1000, 100_000]) {
    const { svc } = detailService(total);
    const d = await svc.detail('o', 'p', 's1');
    assert.equal(d.events.length, MAX_TIMELINE_EVENTS, `${total} events`);
    assert.equal(d.events[0].id, 'e0');
    assert.equal(d.events[d.events.length - 1].id, `e${total - 1}`, 'the end of the session is there');
    const ts = d.events.map((e) => e.ts.getTime());
    assert.deepEqual(ts, [...ts].sort((a, b) => a - b), 'chronological');
    assert.equal(new Set(d.events.map((e) => e.id)).size, d.events.length, 'no event twice');
    assert.equal(d.truncated, true);
    assert.equal(d.totalEvents, total);
    assert.equal(d.omitted!.count, total - MAX_TIMELINE_EVENTS);
    const i = d.omitted!.afterIndex;
    assert.equal(d.events[i].id, `e${MAX_TIMELINE_EVENTS / 2 - 1}`);
    assert.equal(d.omitted!.from.getTime(), d.events[i].ts.getTime());
    assert.equal(d.omitted!.to.getTime(), d.events[i + 1].ts.getTime());
  }
});

test('detail: events inserted between the two reads never appear twice', async () => {
  const { svc } = detailService(MAX_TIMELINE_EVENTS + 1, 3);
  const d = await svc.detail('o', 'p', 's1');
  assert.equal(new Set(d.events.map((e) => e.id)).size, d.events.length);
  assert.equal(d.omitted!.count, 4);
});
