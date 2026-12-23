import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import type { AuditService } from '../core/audit.service.js';
import type { PrismaService } from '../core/prisma.service.js';
import type { SourcemapsService } from '../sourcemaps/sourcemaps.service.js';
import { decodeCursor, encodeCursor } from './issues.cursor.js';
import { IssuesService, MAX_RESOLVED_STACKS } from './issues.service.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const issue = (n: number, t = 1_000_000) => ({ id: ID(n), projectId: 'p', fingerprint: `fp${n}`, firstSeen: new Date(t - 5000), lastSeen: new Date(t), count: 3n });

function listFixture(rows: ReturnType<typeof issue>[]) {
  const calls: { where: Record<string, unknown>; orderBy: unknown; take: number; cursor?: unknown }[] = [];
  const tx = { issue: { findMany: async (a: (typeof calls)[number]) => { calls.push(a); return rows; } }, $queryRaw: async () => [], $executeRaw: async () => 0 };
  const prisma = { tenant: async (fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService;
  return { svc: new IssuesService(prisma, {} as AuditService, {} as SourcemapsService), calls };
}

test('list: the next cursor is a keyset on (sort value, id) of the last row of the page, not a bare id', async () => {
  const rows = [issue(5, 3000), issue(4, 2000), issue(3, 1000)];
  const { svc, calls } = listFixture(rows);
  const r = await svc.list('p', { limit: 2 });
  assert.equal(r.items.length, 2);
  assert.ok(r.nextCursor && !/^[0-9a-f-]{36}$/.test(r.nextCursor));
  assert.deepEqual(decodeCursor(r.nextCursor, 'lastSeen'), { value: new Date(2000), id: ID(4) });
  assert.equal(calls[0].take, 3);
  assert.equal(calls[0].cursor, undefined, 'no Prisma id cursor any more');
  assert.equal(calls[0].where.AND, undefined, 'first page: no keyset clause');
  assert.deepEqual(calls[0].orderBy, [{ lastSeen: 'desc' }, { id: 'desc' }]);
  assert.equal((await listFixture([issue(1)]).svc.list('p', { limit: 2 })).nextCursor, null);
});

test('list: a cursor becomes "strictly after that row" combined with the other filters, in the sort of the request', async () => {
  const { svc, calls } = listFixture([]);
  const cursor = encodeCursor('count', { ...issue(7), count: 40n });
  await svc.list('p', { sort: 'count', cursor, status: 'open', from: '2026-01-01T00:00:00Z', limit: 10 });
  const w = calls[0].where;
  assert.deepEqual(w.AND, [{ count: { lte: 40n }, OR: [{ count: { lt: 40n } }, { count: 40n, id: { lt: ID(7) } }] }], 'the OR plus its redundant range bound');
  assert.deepEqual(w.status, { in: ['open'] });
  assert.ok(w.lastSeen, 'the period filter is kept next to the keyset clause');
  assert.deepEqual(calls[0].orderBy, [{ count: 'desc' }, { id: 'desc' }]);
});

test('list: a period keeps the issues alive during it, one that went on afterwards included', async () => {
  const { svc, calls } = listFixture([]);
  await svc.list('p', { from: '2026-01-01T00:00:00Z', to: '2026-01-08T00:00:00Z' });
  assert.deepEqual(calls[0].where.lastSeen, { gte: new Date('2026-01-01T00:00:00Z') });
  assert.deepEqual(calls[0].where.firstSeen, { lte: new Date('2026-01-08T00:00:00Z') });
});

test('list: an invalid cursor, or one from another sort, is a 400 and runs no query', async () => {
  const { svc, calls } = listFixture([]);
  for (const cursor of ['x', ID(1), encodeCursor('firstSeen', issue(1))]) {
    await assert.rejects(svc.list('p', { cursor, limit: 5 }), BadRequestException, cursor);
  }
  assert.equal(calls.length, 0);
});

test('detail: at most MAX_RESOLVED_STACKS distinct stacks are de-obfuscated, the most recent first; the others stay unresolved', async () => {
  const total = 100;
  const occurrences = Array.from({ length: total }, (_, i) => ({ id: `e${i}`, ts: new Date(10_000 - i), distinct_id: 'd', session_id: null, props: { release: '1.0.0', stack: `Error\n    at f (https://h/a.js:${i + 1}:1)`, message: 'm' } }));
  occurrences.push({ ...occurrences[0], id: 'dup' }); // same stack as the first: shares its result, costs nothing
  let queries = 0;
  const tx = {
    issue: { findFirst: async () => ({ ...issue(1), fingerprint: 'fp' }) },
    $queryRaw: async () => (queries++ === 0 ? occurrences : []),
    session: { findMany: async () => [] },
    $executeRaw: async () => 0,
  };
  const prisma = { withOrg: async (_o: string, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService;
  const asked: string[] = [];
  const maps = { deobfuscate: async (_o: string, _p: string, _r: unknown, stack: string) => { asked.push(stack); return `resolved:${stack}`; } } as unknown as SourcemapsService;
  const svc = new IssuesService(prisma, {} as AuditService, maps);
  const d = await svc.detail('o', 'p', ID(1), { limit: 100 });
  assert.equal(asked.length, MAX_RESOLVED_STACKS);
  assert.deepEqual(asked, occurrences.slice(0, MAX_RESOLVED_STACKS).map((o) => o.props.stack), 'the first (most recent) stacks');
  assert.equal(d.occurrences.length, total + 1, 'every occurrence is still returned');
  assert.equal(d.occurrences.filter((o) => o.stackResolved !== null).length, MAX_RESOLVED_STACKS + 1, 'the duplicate shares the resolution of its twin');
  assert.equal(d.occurrences[MAX_RESOLVED_STACKS].stackResolved, null);
  assert.equal(d.occurrences[total].stackResolved, d.occurrences[0].stackResolved);
  assert.equal(d.occurrences[MAX_RESOLVED_STACKS].stack, occurrences[MAX_RESOLVED_STACKS].props.stack, 'the raw stack is always there');
});

test('detail: a failing de-obfuscation leaves the stack unresolved without failing the page', async () => {
  const tx = {
    issue: { findFirst: async () => ({ ...issue(1), fingerprint: 'fp' }) },
    $queryRaw: (() => { let n = 0; return async () => (n++ === 0 ? [{ id: 'e', ts: new Date(), distinct_id: 'd', session_id: null, props: { release: 'r', stack: 's' } }] : []); })(),
    session: { findMany: async () => [] },
    $executeRaw: async () => 0,
  };
  const prisma = { withOrg: async (_o: string, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService;
  const maps = { deobfuscate: async () => { throw new Error('S3 down'); } } as unknown as SourcemapsService;
  const d = await new IssuesService(prisma, {} as AuditService, maps).detail('o', 'p', ID(1), {});
  assert.equal(d.occurrences[0].stackResolved, null);
});

function detailFixture(occurrences: object[], maps: object) {
  let queries = 0;
  const tx = {
    issue: { findFirst: async () => ({ ...issue(1), fingerprint: 'fp' }) },
    $queryRaw: async () => (queries++ === 0 ? occurrences : []),
    session: { findMany: async () => [] },
    $executeRaw: async () => 0,
  };
  const prisma = { withOrg: async (_o: string, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as PrismaService;
  return new IssuesService(prisma, {} as AuditService, maps as SourcemapsService);
}
const occ = (i: number, props: Record<string, unknown>) => ({ id: `e${i}`, ts: new Date(10_000 - i), distinct_id: 'd', session_id: null, props });

test('detail: occurrences without a (usable) stack or release cost nothing and never use up one of the MAX_RESOLVED_STACKS slots', async () => {
  const noise: Record<string, unknown>[] = [{ release: '1.0.0' }, { release: '1.0.0', stack: 42 }, { release: '1.0.0', stack: '' }, { release: '1.0.0', stack: null }, { stack: 'Error\n    at f (https://h/a.js:1:1)' }, { release: 7, stack: 's' }];
  const real = Array.from({ length: MAX_RESOLVED_STACKS + 5 }, (_, i) => ({ release: '1.0.0', stack: `Error\n    at f (https://h/a.js:${i + 1}:1)` }));
  // 30 occurrences of noise first (the most recent ones), then the real stacks.
  const all = [...Array.from({ length: 30 }, (_, i) => noise[i % noise.length]), ...real].map((p, i) => occ(i, p));
  const asked: unknown[][] = [];
  const maps = { deobfuscate: async (...a: unknown[]) => { asked.push(a); return `resolved:${a[3]}`; } };
  const d = await detailFixture(all, maps).detail('o', 'p', ID(1), { limit: 100 });
  assert.equal(asked.length, MAX_RESOLVED_STACKS, 'the noise did not eat any slot');
  assert.deepEqual(asked.map((a) => a[3]), real.slice(0, MAX_RESOLVED_STACKS).map((r) => r.stack));
  assert.ok(d.occurrences.slice(0, 30).every((o) => o.stackResolved === null), 'no resolution for what has nothing to resolve');
  assert.equal(d.occurrences.filter((o) => o.stackResolved !== null).length, MAX_RESOLVED_STACKS);
  assert.equal(d.occurrences.length, all.length);
});

test('detail: every stack of the page shares one memo of the sourcemaps rows (one query per release, not per stack)', async () => {
  const all = Array.from({ length: 8 }, (_, i) => occ(i, { release: i % 2 ? '1.0.0' : '2.0.0', stack: `Error\n    at f (https://h/a.js:${i + 1}:1)` }));
  const memos = new Set<unknown>();
  const maps = { deobfuscate: async (_o: string, _p: string, _r: unknown, _s: unknown, memo: unknown) => { memos.add(memo); return null; } };
  await detailFixture(all, maps).detail('o', 'p', ID(1), { limit: 100 });
  assert.equal(memos.size, 1);
  assert.ok([...memos][0] instanceof Map, 'the same Map for all the calls of the request');
});
