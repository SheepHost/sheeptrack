// Bounded-memory proofs for the S3 reconciliation, the organization export and the streaming upload: the inputs are far larger than anything
// that may be held at once, the fakes generate them lazily, and the tests assert the batch sizes and the heap actually used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import { EXPORT_BATCH, MAX_EXPORT_EVENTS, TABLES, archiveChunks, type ExportStats } from './org-export.js';
import { RECONCILE_BATCH, ReconcileService } from './reconcile.service.js';

const MB = 1024 * 1024;
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void; // so that the heap measured is what is really retained, not garbage waiting for a collection
const heap = () => { gc(); return process.memoryUsage().heapUsed; };

/** Tracks the peak retained heap above the starting point; call sample() regularly while a large input streams through. */
function heapPeak() {
  const start = heap();
  let peak = 0;
  return { sample: () => { peak = Math.max(peak, heap() - start); }, get mb() { return peak / MB; } };
}

// ---- S3Service.putStream ----

function fakeS3() {
  const s3 = new S3Service();
  const calls: string[] = [];
  const parts: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  (s3.client as { send: unknown }).send = async (cmd: { constructor: { name: string }; input: { Body?: Buffer } }) => {
    const name = cmd.constructor.name;
    calls.push(name);
    if (name === 'CreateMultipartUploadCommand') return { UploadId: 'u1' };
    if (name === 'UploadPartCommand') {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      parts.push(cmd.input.Body!.length);
      await new Promise((r) => setImmediate(r));
      inFlight--;
      return { ETag: `"e${parts.length}"` };
    }
    return {};
  };
  return { s3, calls, parts, get maxInFlight() { return maxInFlight; } };
}

test('putStream: 96 MiB goes up in ~1 MiB parts, one at a time, and the producer is never far ahead of the upload', async () => {
  const f = fakeS3();
  const { s3, calls, parts } = f;
  const chunk = Buffer.alloc(64 * 1024, 1);
  let produced = 0;
  async function* body() {
    for (let i = 0; i < 96 * 16; i++) {
      assert.ok(produced - parts.reduce((a, b) => a + b, 0) <= MB + chunk.length, 'producer ran ahead of the uploaded parts');
      produced += chunk.length;
      yield chunk;
    }
  }
  const total = await s3.putStream('k', body(), 'application/gzip', MB);
  assert.equal(total, 96 * MB);
  assert.equal(parts.length, 96);
  assert.ok(Math.max(...parts) <= MB + chunk.length, `largest part ${Math.max(...parts)}`);
  assert.equal(f.maxInFlight, 1);
  assert.deepEqual([calls[0], calls.at(-1)], ['CreateMultipartUploadCommand', 'CompleteMultipartUploadCommand']);
});

test('putStream: a body that fits in one part is a plain PUT; a failing body aborts the multipart upload', async () => {
  const small = fakeS3();
  assert.equal(await small.s3.putStream('k', (async function* () { yield 'ab'; yield Buffer.from('cd'); })(), 'text/plain', MB), 4);
  assert.deepEqual(small.calls, ['PutObjectCommand']);

  const bad = fakeS3();
  await assert.rejects(bad.s3.putStream('k', (async function* () { yield Buffer.alloc(2 * MB); throw new Error('boom'); })(), 'x', MB), /boom/);
  assert.deepEqual(bad.calls.filter((c) => c !== 'UploadPartCommand'), ['CreateMultipartUploadCommand', 'AbortMultipartUploadCommand']);
});

// ---- archiveChunks (organization export) ----

const head = { exportedAt: '2026-01-01T00:00:00.000Z', format: 'sheeptrack-org-export/1', organization: { id: 'o', n: 1n }, members: [], projects: [{ id: 'p' }], apiKeys: [] };
const stats = (): ExportStats => ({ tables: {}, blobs: 0, eventsTruncated: false });
const collect = async (it: AsyncIterable<string>) => { let s = ''; for await (const c of it) s += c; return s; };

test('archiveChunks: same document as stringifying the whole archive at once', async () => {
  const rows: Record<string, unknown[]> = { persons: [{ a: 1 }, { a: 2 }, { a: 3 }], events: [{ id: 'e1', ts: '2026-01-01' }] };
  const blobs = [{ key: 'o/x/1', size: 1 }, { key: 'o/x/2', size: 2 }];
  const src = {
    async *rows(table: string) { const r = (rows[table] ?? []).map((x) => JSON.stringify(x)); for (let i = 0; i < r.length; i += 2) yield r.slice(i, i + 2); },
    async *blobs() { yield* blobs; },
  };
  const st = stats();
  const text = await collect(archiveChunks(head, src, st));
  const tables = Object.fromEntries(TABLES.map((t) => [t, rows[t] ?? []]));
  assert.equal(text, JSON.stringify({ ...head, tables, eventsTruncated: false, blobs }, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
  assert.equal(st.blobs, 2);
  assert.equal(st.tables.persons, 3);
  assert.equal(st.tables.sessions, 0);
});

test('archiveChunks: 1.1M events (~220 MB of JSON) stream through in batches, capped at 1M and flagged, with a small heap', async () => {
  const row = JSON.stringify({ id: 'x'.repeat(36), props: 'y'.repeat(160) });
  let produced = 0;
  let maxBatch = 0;
  let asked: number | undefined;
  const src = {
    async *rows(table: string, limit?: number) {
      if (table !== 'events') return;
      asked = limit;
      const batch = Array.from({ length: EXPORT_BATCH }, () => row);
      for (let left = 1_100_000; left > 0; left -= batch.length) {
        const b = left >= batch.length ? batch : batch.slice(0, left);
        maxBatch = Math.max(maxBatch, b.length);
        produced += b.length;
        yield b;
      }
    },
    async *blobs() { /* none */ },
  };
  const st = stats();
  const peak = heapPeak();
  let bytes = 0;
  let n = 0;
  for await (const c of archiveChunks(head, src, st)) {
    bytes += c.length;
    if (++n % 100 === 0) peak.sample();
  }
  assert.equal(st.tables.events, MAX_EXPORT_EVENTS);
  assert.equal(st.eventsTruncated, true);
  assert.equal(asked, MAX_EXPORT_EVENTS + 1, 'the database is asked for one row past the cap, no more');
  assert.equal(maxBatch, EXPORT_BATCH);
  assert.ok(bytes > 180 * MB, `streamed ${bytes / MB} MB`);
  assert.ok(peak.mb < 24, `heap grew by ${peak.mb.toFixed(1)} MB while streaming ${(bytes / MB).toFixed(0)} MB`);
  assert.ok(produced >= MAX_EXPORT_EVENTS);
});

// ---- ReconcileService ----

const pad = (i: number) => String(i).padStart(8, '0');
const ORG = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const GHOST = '33333333-3333-4333-8333-333333333333';
const keyOf = (i: number) => `o/${ORG}/p/${PROJECT}/s/s_${pad(i)}/0.json.gz`;
const indexOf = (key: string) => Number(/s_(\d{8})\//.exec(key)![1]);

test('reconcile: 1.2M blobs against 1.2M rows (both lazily generated) are merged page by page with a small heap', async () => {
  const N = 1_200_000;
  const old = new Date('2020-01-01');
  const blobMissing = (i: number) => i % 300_000 === 7; // row without blob
  const rowMissing = (i: number) => i % 250_000 === 11; // blob without row
  let expectBlobs = 0;
  let expectRows = 0;
  for (let i = 0; i < N; i++) { if (rowMissing(i) && !blobMissing(i)) expectBlobs++; if (blobMissing(i) && !rowMissing(i)) expectRows++; }
  const peak = heapPeak();
  let listed = 0;
  const deletedKeys: string[] = [];
  const deleteBatches: number[] = [];
  const deletedPrefixes: string[] = [];
  const pageSizes: number[] = [];
  const goneBatches: number[] = [];
  let goneRows = 0;

  const s3 = {
    async *list(prefix: string) {
      assert.equal(prefix, `o/${ORG}/p/${PROJECT}/s/`);
      for (let i = 0; i < N; i++) {
        if (blobMissing(i)) continue;
        if (++listed % 20_000 === 0) peak.sample();
        yield { key: keyOf(i), size: 1, lastModified: old };
      }
    },
    async *listPrefixes(prefix: string) { yield* prefix === 'o/' ? [`o/${ORG}/`, 'o/not-an-org/'] : [`o/${ORG}/p/${PROJECT}/`, `o/${ORG}/p/${GHOST}/`]; },
    async deleteKeys(keys: string[]) { deleteBatches.push(keys.length); if (keys.length) deletedKeys.push(...keys); },
    async deletePrefix(prefix: string) { deletedPrefixes.push(prefix); return 3; },
  };
  const tx = {
    async $queryRaw(_s: TemplateStringsArray, _project: string, after: string, limit: number) {
      pageSizes.push(limit);
      const out: unknown[] = [];
      for (let i = after ? indexOf(after) + 1 : 0; i < N && out.length < limit; i++) if (!rowRemoved(i)) out.push({ session_id: `s_${pad(i)}`, seq: 0, s3_key: keyOf(i), created_at: old });
      return out;
    },
    async $executeRaw() { return 0; },
    replayChunk: { async deleteMany(a: { where: { OR: unknown[] } }) { goneBatches.push(a.where.OR.length); goneRows += a.where.OR.length; } },
  };
  const rowRemoved = rowMissing;
  const prisma = {
    project: {
      async findMany(a: { where: { id: { gt?: string; in?: string[] } } }) {
        if (a.where.id.in) return a.where.id.in.filter((id) => id === PROJECT).map((id) => ({ id, organizationId: ORG }));
        return a.where.id.gt! < PROJECT ? [{ id: PROJECT, organizationId: ORG }] : [];
      },
    },
    withOrg: <T>(_org: string, fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };

  const svc = new ReconcileService(prisma as unknown as PrismaService, s3 as unknown as S3Service);
  const r = await svc.run(new Date());

  assert.deepEqual(deletedPrefixes, [`o/${ORG}/p/${GHOST}/`], 'unknown project: whole prefix, known one untouched');
  assert.equal(r.orphanBlobs, 3 + expectBlobs);
  assert.equal(r.orphanRows, expectRows);
  assert.equal(deletedKeys.length, expectBlobs);
  assert.ok(deletedKeys.every((k) => rowMissing(indexOf(k))));
  assert.equal(goneRows, expectRows);
  assert.ok(Math.max(...deleteBatches, ...goneBatches, ...pageSizes) <= RECONCILE_BATCH, 'no batch beyond RECONCILE_BATCH');
  assert.ok(pageSizes.length >= N / RECONCILE_BATCH, 'rows were read page by page, not at once');
  assert.ok(peak.mb < 24, `heap grew by ${peak.mb.toFixed(1)} MB while merging ${N} keys`);
});
