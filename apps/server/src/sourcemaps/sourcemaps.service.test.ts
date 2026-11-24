import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import { SourcemapsService } from './sourcemaps.service.js';

const MAP = (extra = '') => Buffer.from(JSON.stringify({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA', extra }));
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const KEY = (b: Buffer, file = 'assets/app.js.map') => `o/org/p/proj/sourcemaps/1.0.0/${digest(b)}/${file}`;

/** In-memory stand-ins: a `sourcemaps` table with its unique row, a bucket, and hooks to inject failures. */
function fixture(opts: { uniqueFailures?: number; failWith?: unknown; deleteFails?: boolean } = {}) {
  const rows = new Map<string, { id: string; release: string; file: string; createdAt: Date; s3Key: string }>();
  const bucket = new Map<string, Buffer>();
  const log = { attempts: 0, deleted: [] as string[] };
  let uniqueFailures = opts.uniqueFailures ?? 0;
  const tx = {
    $queryRaw: async (_s: TemplateStringsArray, ...v: unknown[]) => { const r = rows.get(`${v[0]}/${v[1]}/${v[2]}`); return r ? [{ s3_key: r.s3Key }] : []; },
    sourcemap: {
      findMany: async ({ where }: { where: { projectId: string; release: string } }) => [...rows.values()].filter((r) => r.release === where.release).map((r) => ({ file: r.file, s3Key: r.s3Key })),
      upsert: async ({ where, create, update }: { where: { projectId_release_file: { projectId: string; release: string; file: string } }; create: { s3Key: string }; update: { s3Key: string; createdAt: Date } }) => {
        log.attempts++;
        if (opts.failWith) throw opts.failWith;
        if (uniqueFailures > 0) { uniqueFailures--; throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }); }
        const w = where.projectId_release_file;
        const k = `${w.projectId}/${w.release}/${w.file}`;
        const cur = rows.get(k);
        const row = cur ? { ...cur, ...update } : { id: 'row1', release: w.release, file: w.file, createdAt: new Date(), s3Key: create.s3Key };
        rows.set(k, row);
        return { id: row.id, release: row.release, file: row.file, createdAt: row.createdAt };
      },
    },
  };
  const prisma = { withOrg: async (_o: string, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService;
  const s3 = {
    bucket: 'b',
    put: async (k: string, b: Buffer) => { bucket.set(k, b); },
    deleteKeys: async (ks: string[]) => { if (opts.deleteFails) throw new Error('S3 down'); for (const k of ks) { bucket.delete(k); log.deleted.push(k); } },
    client: { send: async (cmd: { input: { Key: string } }) => { const b = bucket.get(cmd.input.Key); if (!b) throw new Error('NoSuchKey'); return { Body: { transformToByteArray: async () => new Uint8Array(b) } }; } },
  } as unknown as S3Service;
  return { svc: new SourcemapsService(prisma, s3), rows, bucket, log };
}

test('upload: the S3 key carries a digest of the content and the response does not expose it', async () => {
  const { svc, bucket, rows } = fixture();
  const body = MAP();
  const out = await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', body);
  assert.deepEqual(Object.keys(out).sort(), ['createdAt', 'file', 'id', 'release']);
  assert.deepEqual([...bucket.keys()], [KEY(body)]);
  assert.equal([...rows.values()][0].s3Key, KEY(body));
});

test('upload: a re-upload with other content lands on a new key, the row follows and the previous object is deleted', async () => {
  const { svc, bucket, rows, log } = fixture();
  const a = MAP('a'), b = MAP('b');
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', a);
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', b);
  assert.deepEqual([...bucket.keys()], [KEY(b)]);
  assert.equal([...rows.values()][0].s3Key, KEY(b));
  assert.deepEqual(log.deleted, [KEY(a)]);
});

test('upload: the same content again keeps its object (the old key is the new key)', async () => {
  const { svc, bucket, log } = fixture();
  const a = MAP('a');
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', a);
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', a);
  assert.deepEqual([...bucket.keys()], [KEY(a)]);
  assert.deepEqual(log.deleted, []);
});

test('upload: a row written with the former fixed key is replaced and that object removed', async () => {
  const { svc, bucket, rows, log } = fixture();
  const legacy = 'o/org/p/proj/sourcemaps/1.0.0/assets/app.js.map';
  bucket.set(legacy, MAP('old'));
  rows.set('proj/1.0.0/assets/app.js.map', { id: 'row1', release: '1.0.0', file: 'assets/app.js.map', createdAt: new Date(0), s3Key: legacy });
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('new'));
  assert.deepEqual(log.deleted, [legacy]);
  assert.equal(bucket.has(legacy), false);
});

test('upload: a unique violation (two uploads of the same file racing) is retried instead of a 500', async () => {
  const { svc, log, rows } = fixture({ uniqueFailures: 2 });
  const out = await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP());
  assert.equal(log.attempts, 3, 'two failures, the third attempt wins');
  assert.equal(out.file, 'assets/app.js.map');
  assert.equal(rows.size, 1);
});

test('upload: a persistent unique violation gives up after 3 attempts, any other error at once', async () => {
  const stuck = fixture({ uniqueFailures: 99 });
  await assert.rejects(stuck.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP()), { code: 'P2002' });
  assert.equal(stuck.log.attempts, 3);
  const broken = fixture({ failWith: Object.assign(new Error('connection lost'), { code: 'P1001' }) });
  await assert.rejects(broken.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP()), { message: 'connection lost' });
  assert.equal(broken.log.attempts, 1);
});

test('upload: the previous object that cannot be deleted does not fail the upload', async () => {
  const { svc, rows } = fixture({ deleteFails: true });
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('a'));
  const out = await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('b'));
  assert.equal(out.file, 'assets/app.js.map');
  assert.equal([...rows.values()][0].s3Key, KEY(MAP('b')));
});

test('upload: the parsed map cached under the replaced key is released', async () => {
  const { svc } = fixture();
  const a = MAP('a');
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', a);
  let destroyed = 0;
  (svc as unknown as { maps: { set: (k: string, v: Promise<unknown>) => void } }).maps.set(KEY(a), Promise.resolve({ destroy: () => { destroyed++; } }));
  await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('b'));
  await new Promise((r) => setImmediate(r));
  assert.equal(destroyed, 1);
});

test('upload: invalid input is refused before anything is stored', async () => {
  const { svc, bucket } = fixture();
  await assert.rejects(svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', Buffer.from('{"version":2}')), BadRequestException);
  await assert.rejects(svc.upload('org', 'proj', '1.0.0', 'x.txt', Buffer.from('x')), BadRequestException);
  await assert.rejects(svc.upload('org', 'proj', '1.0.0', 'mapping.txt', Buffer.alloc(0)), BadRequestException);
  assert.equal(bucket.size, 0);
});

test('deobfuscate: an R8 mapping restores the original line; a stack nothing applies to is null, even when it is over the size bounds', async () => {
  const { svc } = fixture();
  await svc.upload('org', 'proj', '1.0.0', 'mapping.txt', Buffer.from('com.shop.Cart -> a.d:\n    1:3:void foo():10:12 -> a\n'));
  assert.equal(await svc.deobfuscate('org', 'proj', '1.0.0', 'Boom\n\tat a.d.a(SourceFile:2)'), 'Boom\n\tat com.shop.Cart.foo(SourceFile:11)');
  assert.equal(await svc.deobfuscate('org', 'proj', '1.0.0', 'Boom\n\tat other.Cls.m(SourceFile:2)'), null);
  assert.equal(await svc.deobfuscate('org', 'proj', '1.0.0', 'x'.repeat(30_000)), null, 'only truncated, nothing resolved: not reported as a resolved stack');
  assert.equal(await svc.deobfuscate('org', 'proj', '9.9.9', 'Boom\n\tat a.d.a(SourceFile:2)'), null, 'no files for this release');
  assert.equal(await svc.deobfuscate('org', 'proj', 42, 'x'), null);
});
