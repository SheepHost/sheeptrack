import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import { MAX_MAPS_PER_REQUEST, MAX_MAPS_PER_STACK, NEGATIVE_TTL_MS, SourcemapsService, type SourcemapFile } from './sourcemaps.service.js';

const MAP = (extra = '') => Buffer.from(JSON.stringify({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA', extra }));
/** One key per upload: `sourcemaps/{release}/{uuid}/{file}`, never derived from the content. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** True for `o/org/p/proj/sourcemaps/1.0.0/{uuid}/{file}` (checked with fixed patterns: no RegExp built from a variable). */
const keyOk = (key: string, file = 'assets/app.js.map'): boolean => {
  const prefix = 'o/org/p/proj/sourcemaps/1.0.0/';
  const rest = key.startsWith(prefix) ? key.slice(prefix.length) : '';
  const slash = rest.indexOf('/');
  return slash > 0 && UUID_RE.test(rest.slice(0, slash)) && rest.slice(slash + 1) === file;
};
const tick = () => new Promise<void>((r) => setImmediate(r));
const until = async (cond: () => boolean) => { for (let i = 0; i < 1000 && !cond(); i++) await tick(); assert.ok(cond(), 'condition never became true'); };

type Opts = {
  uniqueFailures?: number; failWith?: unknown; deleteFails?: boolean;
  /** The upsert applies, then fails: a commit whose acknowledgement was lost. */
  failAfterWrite?: boolean; findFirstFails?: boolean;
  /** Runs right after an object is written (before the transaction): lets a test hold one upload at that point. */
  afterPut?: (key: string) => Promise<void>;
};

/**
 * In-memory stand-ins: a `sourcemaps` table with its unique row, a bucket, hooks to inject failures, and what matters for the races:
 * `pg_advisory_xact_lock` is a real mutex held until the "transaction" ends, and the read of the previous key is made at a yield point
 * (a read that another transaction can overtake if nothing serializes them).
 */
function fixture(opts: Opts = {}) {
  const rows = new Map<string, { id: string; release: string; file: string; createdAt: Date; s3Key: string }>();
  const bucket = new Map<string, Buffer>();
  const log = { attempts: 0, deleted: [] as string[], gets: 0, finds: 0, puts: [] as string[] };
  let uniqueFailures = opts.uniqueFailures ?? 0;
  const locks = new Map<string, Promise<void>>();
  const base = {
    $queryRaw: async (_s: TemplateStringsArray, ...v: unknown[]) => { const r = rows.get(`${v[0]}/${v[1]}/${v[2]}`); const out = r ? [{ s3_key: r.s3Key }] : []; await tick(); return out; },
    sourcemap: {
      findMany: async ({ where }: { where: { projectId: string; release: string } }) => { log.finds++; return [...rows.values()].filter((r) => r.release === where.release).map((r) => ({ file: r.file, s3Key: r.s3Key })); },
      findFirst: async ({ where }: { where: { projectId: string; release: string; file: string } }) => {
        if (opts.findFirstFails) throw new Error('db unreachable');
        const r = rows.get(`${where.projectId}/${where.release}/${where.file}`);
        return r ? { s3Key: r.s3Key } : null;
      },
      upsert: async ({ where, create, update }: { where: { projectId_release_file: { projectId: string; release: string; file: string } }; create: { s3Key: string }; update: { s3Key: string; createdAt: Date } }) => {
        log.attempts++;
        if (opts.failWith) throw opts.failWith;
        if (uniqueFailures > 0) { uniqueFailures--; throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }); }
        const w = where.projectId_release_file;
        const k = `${w.projectId}/${w.release}/${w.file}`;
        const cur = rows.get(k);
        const row = cur ? { ...cur, ...update } : { id: 'row1', release: w.release, file: w.file, createdAt: new Date(), s3Key: create.s3Key };
        rows.set(k, row);
        if (opts.failAfterWrite) throw new Error('connection lost after commit');
        return { id: row.id, release: row.release, file: row.file, createdAt: row.createdAt };
      },
    },
  };
  const prisma = {
    withOrg: async (_o: string, fn: (t: typeof base & { $executeRaw: (s: TemplateStringsArray, key: string) => Promise<number> }) => unknown) => {
      const held: (() => void)[] = [];
      const tx = {
        ...base,
        $executeRaw: async (_s: TemplateStringsArray, key: string) => {
          while (locks.has(key)) await locks.get(key);
          let release!: () => void;
          locks.set(key, new Promise<void>((r) => { release = () => { locks.delete(key); r(); }; }));
          held.push(release);
          return 0;
        },
      };
      try { return await fn(tx); } finally { held.forEach((r) => r()); }
    },
  } as unknown as PrismaService;
  const s3 = {
    bucket: 'b',
    put: async (k: string, b: Buffer, _t?: string, _e?: string, signal?: AbortSignal) => { bucket.set(k, b); log.puts.push(k); await opts.afterPut?.(k); if (signal?.aborted) throw new Error('aborted'); },
    deleteKeys: async (ks: string[]) => { if (opts.deleteFails) throw new Error('S3 down'); for (const k of ks) { bucket.delete(k); log.deleted.push(k); } },
    client: { send: async (cmd: { input: { Key: string } }) => { log.gets++; const b = bucket.get(cmd.input.Key); if (!b) throw new Error('NoSuchKey'); return { Body: { transformToByteArray: async () => new Uint8Array(b) } }; } },
  } as unknown as S3Service;
  return { svc: new SourcemapsService(prisma, s3), rows, bucket, log };
}
const FILE = 'assets/app.js.map';
const rowKey = (f: { rows: Map<string, { s3Key: string }> }) => [...f.rows.values()][0].s3Key;

test('upload: the S3 key is unique to the upload (not derived from the content) and the response does not expose it', async () => {
  const { svc, bucket, rows } = fixture();
  const out = await svc.upload('org', 'proj', '1.0.0', FILE, MAP());
  assert.deepEqual(Object.keys(out).sort(), ['createdAt', 'file', 'id', 'release']);
  assert.equal(bucket.size, 1);
  assert.ok(keyOk([...bucket.keys()][0]), [...bucket.keys()][0]);
  assert.equal([...rows.values()][0].s3Key, [...bucket.keys()][0]);
});

test('upload: a re-upload lands on a new key, the row follows and the previous object is deleted (same content or not)', async () => {
  for (const [a, b] of [[MAP('a'), MAP('b')], [MAP('a'), MAP('a')]]) {
    const f = fixture();
    await f.svc.upload('org', 'proj', '1.0.0', FILE, a);
    const first = rowKey(f);
    await f.svc.upload('org', 'proj', '1.0.0', FILE, b);
    const second = rowKey(f);
    assert.notEqual(second, first);
    assert.deepEqual([...f.bucket.keys()], [second]);
    assert.deepEqual(f.log.deleted, [first]);
  }
});

test('upload: B (content Y) racing C (content X, already in place) never leaves the row on a deleted object', async () => {
  // The review scenario: the row points at the object of X; C uploads X again and is held between its put and its transaction;
  // B uploads Y and commits (deleting the object of X); C then commits. With a key derived from the content, C's put re-created
  // B's "previous" object, B deleted it, and C's commit pointed the row at it and deleted Y: the row ended on nothing.
  let gate: (() => void) | undefined;
  let hold = false;
  const f = fixture({ afterPut: async () => { if (hold) await new Promise<void>((r) => { gate = r; }); } });
  const X = MAP('x'), Y = MAP('y');
  await f.svc.upload('org', 'proj', '1.0.0', FILE, X);
  hold = true;
  const c = f.svc.upload('org', 'proj', '1.0.0', FILE, X);
  await until(() => gate !== undefined);
  hold = false;
  await f.svc.upload('org', 'proj', '1.0.0', FILE, Y);
  gate!();
  await c;
  const key = rowKey(f);
  assert.ok(f.bucket.has(key), 'the object the row points at exists');
  assert.deepEqual([...f.bucket.keys()], [key], 'and it is the only one left');
  assert.deepEqual(f.bucket.get(key), X, 'C committed last: the row has its content');
});

test('upload: two concurrent first uploads of a file leave exactly one object, the one of the row (the advisory lock serializes them)', async () => {
  for (const n of [2, 5]) {
    const f = fixture();
    const bodies = Array.from({ length: n }, (_, i) => MAP(`v${i}`));
    await Promise.all(bodies.map((b) => f.svc.upload('org', 'proj', '1.0.0', FILE, b)));
    assert.equal(f.rows.size, 1);
    assert.deepEqual([...f.bucket.keys()], [rowKey(f)], `${n} uploads: the others were deleted by their successor`);
    assert.equal(f.log.deleted.length, n - 1);
  }
});

test('upload: uploads of different files or releases do not wait for each other', async () => {
  let gate: (() => void) | undefined;
  const f = fixture({ afterPut: async (k) => { if (k.endsWith('/a.js.map')) await new Promise<void>((r) => { gate = r; }); } });
  const slow = f.svc.upload('org', 'proj', '1.0.0', 'a.js.map', MAP('a'));
  await until(() => gate !== undefined);
  await f.svc.upload('org', 'proj', '1.0.0', 'b.js.map', MAP('b')); // would hang if the lock were per project
  gate!();
  await slow;
  assert.equal(f.rows.size, 2);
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
  const { svc, log, rows, bucket } = fixture({ uniqueFailures: 2 });
  const out = await svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP());
  assert.equal(log.attempts, 3, 'two failures, the third attempt wins');
  assert.equal(out.file, 'assets/app.js.map');
  assert.equal(rows.size, 1);
  assert.deepEqual([...bucket.keys()], [rowKey({ rows })], 'the retries reuse the object already written');
});

test('upload: a persistent unique violation gives up after 3 attempts, any other error at once; neither leaves the object behind', async () => {
  const stuck = fixture({ uniqueFailures: 99 });
  await assert.rejects(stuck.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP()), { code: 'P2002' });
  assert.equal(stuck.log.attempts, 3);
  assert.equal(stuck.bucket.size, 0, 'the object written for the failed upload is removed');
  const broken = fixture({ failWith: Object.assign(new Error('connection lost'), { code: 'P1001' }) });
  await assert.rejects(broken.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP()), { message: 'connection lost' });
  assert.equal(broken.log.attempts, 1);
  assert.equal(broken.bucket.size, 0);
});

test('upload: a failed replacement removes its own object only; the one the row points at stays', async () => {
  const current = 'o/org/p/proj/sourcemaps/1.0.0/current/assets/app.js.map';
  const broken = fixture({ failWith: new Error('boom') });
  broken.rows.set('proj/1.0.0/assets/app.js.map', { id: 'r', release: '1.0.0', file: FILE, createdAt: new Date(), s3Key: current });
  broken.bucket.set(current, MAP('a'));
  await assert.rejects(broken.svc.upload('org', 'proj', '1.0.0', FILE, MAP('b')), { message: 'boom' });
  assert.deepEqual([...broken.bucket.keys()], [current]);
});

test('upload: when the failure may have been a commit (the row points at the new object), the object is kept', async () => {
  const f = fixture({ failAfterWrite: true });
  await assert.rejects(f.svc.upload('org', 'proj', '1.0.0', FILE, MAP()), { message: 'connection lost after commit' });
  assert.ok(f.bucket.has(rowKey(f)), 'deleting it would leave a row pointing at nothing');
});

test('upload: when the row cannot be checked after a failure, the object is kept (an orphan beats a dangling row) and the original error is thrown', async () => {
  const f = fixture({ failWith: new Error('boom'), findFirstFails: true });
  await assert.rejects(f.svc.upload('org', 'proj', '1.0.0', FILE, MAP()), { message: 'boom' });
  assert.equal(f.bucket.size, 1);
});

test('upload: an orphan that cannot be deleted does not mask the original error', async () => {
  const f = fixture({ failWith: new Error('boom'), deleteFails: true });
  await assert.rejects(f.svc.upload('org', 'proj', '1.0.0', FILE, MAP()), { message: 'boom' });
});

test('upload: the previous object that cannot be deleted does not fail the upload', async () => {
  const f = fixture({ deleteFails: true });
  await f.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('a'));
  const out = await f.svc.upload('org', 'proj', '1.0.0', 'assets/app.js.map', MAP('b'));
  assert.equal(out.file, 'assets/app.js.map');
  assert.ok(keyOk(rowKey(f)), rowKey(f));
});

test('upload: the parsed map cached under the replaced key is released', async () => {
  const f = fixture();
  await f.svc.upload('org', 'proj', '1.0.0', FILE, MAP('a'));
  const old = rowKey(f);
  let destroyed = 0;
  (f.svc as unknown as { maps: { set: (k: string, v: unknown) => void } }).maps.set(old, { p: Promise.resolve({ destroy: () => { destroyed++; } }), refs: 0, evicted: false });
  await f.svc.upload('org', 'proj', '1.0.0', FILE, MAP('b'));
  await tick();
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

test('deobfuscate: a mapping.txt that cannot be read or parsed is no mapping (null), like a broken source map, and is not retried at once', async () => {
  const { svc } = fixture();
  await svc.upload('org', 'proj', '1.0.0', 'mapping.txt', Buffer.from('com.shop.Cart -> a.d:\n    1:3:void foo():10:12 -> a\n'));
  let loads = 0;
  // What the store hands back blows up when it is read as text (stands in for any failure of parseR8 itself).
  (svc as unknown as { load: () => Promise<unknown> }).load = async () => { loads++; return { toString() { throw new Error('unreadable mapping'); } }; };
  const stack = 'Boom\n\tat a.d.a(SourceFile:2)';
  assert.equal(await svc.deobfuscate('org', 'proj', '1.0.0', stack), null);
  assert.equal(await svc.deobfuscate('org', 'proj', '1.0.0', stack), null);
  assert.equal(loads, 1, 'the failure is remembered for NEGATIVE_TTL_MS');
});

const JS_STACK = 'Error: x\n    at f (https://h/assets/app.js:1:1)';

test('deobfuscate: an object that cannot be loaded is not asked for again for NEGATIVE_TTL_MS, then it is (a transient failure heals)', async () => {
  const f = fixture();
  let now = 1_000_000;
  f.svc.clock = () => now;
  await f.svc.upload('org', 'proj', '1.0.0', FILE, MAP());
  const key = rowKey(f);
  const body = f.bucket.get(key)!;
  f.bucket.delete(key); // the row survives, its object is gone
  for (let i = 0; i < 4; i++) assert.equal(await f.svc.deobfuscate('org', 'proj', '1.0.0', JS_STACK), null);
  assert.equal(f.log.gets, 1, 'one GetObject for four stacks');
  now += NEGATIVE_TTL_MS - 1;
  assert.equal(await f.svc.deobfuscate('org', 'proj', '1.0.0', JS_STACK), null);
  assert.equal(f.log.gets, 1, 'still inside the window (last millisecond)');
  f.bucket.set(key, body); // S3 is back
  now += 1;
  assert.match((await f.svc.deobfuscate('org', 'proj', '1.0.0', JS_STACK))!, /a\.ts:1:1/, 'window over: asked again, and resolved');
  assert.equal(f.log.gets, 2);
  assert.ok(await f.svc.deobfuscate('org', 'proj', '1.0.0', JS_STACK));
  assert.equal(f.log.gets, 2, 'a success is cached as before');
});

test('deobfuscate: an unreadable map and a missing R8 mapping are held back the same way, and a new upload is never masked by it', async () => {
  const f = fixture();
  const now = 5;
  f.svc.clock = () => now;
  await f.svc.upload('org', 'proj', '1.0.0', 'mapping.txt', Buffer.from('com.shop.Cart -> a.d:\n    1:3:void foo():10:12 -> a\n'));
  const r8 = rowKey(f);
  const text = f.bucket.get(r8)!;
  f.bucket.delete(r8);
  const R8_STACK = 'Boom\n\tat a.d.a(SourceFile:2)';
  for (let i = 0; i < 3; i++) assert.equal(await f.svc.deobfuscate('org', 'proj', '1.0.0', R8_STACK), null);
  assert.equal(f.log.gets, 1);
  // The row is replaced: its new object has a new key, so the failure remembered for the old one does not apply.
  f.bucket.set(r8, text);
  await f.svc.upload('org', 'proj', '1.0.0', 'mapping.txt', text);
  assert.equal(await f.svc.deobfuscate('org', 'proj', '1.0.0', R8_STACK), 'Boom\n\tat com.shop.Cart.foo(SourceFile:11)');
  // A map that does not parse fails once per window, not per stack.
  const g = fixture();
  g.svc.clock = () => now;
  await g.svc.upload('org', 'proj', '1.0.0', FILE, MAP());
  g.bucket.set(rowKey(g), Buffer.from('not json'));
  for (let i = 0; i < 3; i++) assert.equal(await g.svc.deobfuscate('org', 'proj', '1.0.0', JS_STACK), null);
  assert.equal(g.log.gets, 1);
});

test('deobfuscate: stacks sharing a memo read the files of a release once; without a memo each stack reads them', async () => {
  const f = fixture();
  await f.svc.upload('org', 'proj', '1.0.0', FILE, MAP());
  const stacks = Array.from({ length: 6 }, (_, i) => `Error: x\n    at f (https://h/assets/app.js:1:${i + 1})`);
  const memo = new Map<string, Promise<SourcemapFile[]>>();
  const out = await Promise.all(stacks.map((s) => f.svc.deobfuscate('org', 'proj', '1.0.0', s, memo)));
  assert.ok(out.every((o) => o !== null));
  assert.equal(f.log.finds, 1, 'six concurrent stacks, one query');
  await f.svc.deobfuscate('org', 'proj', '2.0.0', stacks[0], memo);
  assert.equal(f.log.finds, 2, 'another release is another query');
  await f.svc.deobfuscate('org', 'proj', '1.0.0', stacks[0], memo);
  assert.equal(f.log.finds, 2);
  await Promise.all(stacks.map((s) => f.svc.deobfuscate('org', 'proj', '1.0.0', s)));
  assert.equal(f.log.finds, 8, 'no memo: one query per stack, as before');
});

const frame = (i: number) => '    at f (https://h/assets/m' + i + '.js:1:1)';
const manyFrames = (n: number) => 'Error: x\n' + Array.from({ length: n }, (_, i) => frame(i)).join('\n');
async function withMaps(f: ReturnType<typeof fixture>, n: number) {
  for (let i = 0; i < n; i++) await f.svc.upload('org', 'proj', '1.0.0', 'assets/m' + i + '.js.map', MAP(String(i)));
}
const mappedCount = (s: string | null) => (s?.match(/a\.ts:1:1/g) ?? []).length;

test('deobfuscate: one stack loads at most MAX_MAPS_PER_STACK distinct maps (just below, at, above)', async () => {
  for (const n of [MAX_MAPS_PER_STACK - 1, MAX_MAPS_PER_STACK, MAX_MAPS_PER_STACK + 1, 60]) {
    const f = fixture();
    await withMaps(f, n);
    f.log.gets = 0;
    const out = await f.svc.deobfuscate('org', 'proj', '1.0.0', manyFrames(n));
    assert.equal(mappedCount(out), Math.min(n, MAX_MAPS_PER_STACK), 'n=' + n);
    assert.equal(f.log.gets, Math.min(n, MAX_MAPS_PER_STACK), 'n=' + n);
  }
});

test('deobfuscate: a shared budget bounds the maps of a whole request, and a map already in it is free', async () => {
  const f = fixture();
  await withMaps(f, 30);
  f.log.gets = 0;
  const budget = new Set<string>();
  const stackFrom = (s: number) => 'Error: x\n' + Array.from({ length: 6 }, (_, i) => frame(s + i)).join('\n');
  const outs = await Promise.all([0, 6, 12, 18].map((s) => f.svc.deobfuscate('org', 'proj', '1.0.0', stackFrom(s), undefined, budget)));
  assert.equal(budget.size, MAX_MAPS_PER_REQUEST);
  assert.equal(f.log.gets, MAX_MAPS_PER_REQUEST);
  assert.equal(outs.reduce((n, o) => n + mappedCount(o), 0), MAX_MAPS_PER_REQUEST);
  assert.equal(mappedCount(await f.svc.deobfuscate('org', 'proj', '1.0.0', manyFrames(1), undefined, budget)), 1, 'a map already counted still resolves');
  assert.equal(mappedCount(await f.svc.deobfuscate('org', 'proj', '1.0.0', stackFrom(24), undefined, budget)), 0, 'a new one is over budget');
});

test('deobfuscate: a map evicted while a stack reads it is destroyed after that stack, not during', async () => {
  const f = fixture();
  await withMaps(f, 1);
  const svc = f.svc as unknown as { maps: { delete: (k: string) => void }; lease: (k: string) => { p: Promise<{ destroy: () => void } | null> } | null; release: (e: unknown) => void };
  const key = [...f.bucket.keys()][0];
  const e = svc.lease(key)!;
  const c = (await e.p)!;
  let destroyed = 0;
  const real = c.destroy.bind(c);
  c.destroy = () => { destroyed++; real(); };
  svc.maps.delete(key);
  await tick();
  assert.equal(destroyed, 0, 'still in use');
  svc.release(e);
  await tick();
  assert.equal(destroyed, 1, 'destroyed once the last user is done');
});

test('upload: a cancelled S3 write fails the upload and leaves no row and no object', async () => {
  const f = fixture();
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(f.svc.upload('org', 'proj', '1.0.0', FILE, MAP(), ctl.signal), { message: 'aborted' });
  assert.equal(f.bucket.size, 0);
});
