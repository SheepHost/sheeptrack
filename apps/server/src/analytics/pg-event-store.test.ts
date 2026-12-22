import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestSignal } from '../core/request-signal.js';
import type { PrismaService } from '../core/prisma.service.js';
import { PgEventStore } from './pg-event-store.js';

type Runner = { run<T>(s: { orgId: string }, fn: (run: (q: unknown) => Promise<unknown>) => Promise<T>): Promise<T> };
const tick = () => new Promise((r) => setImmediate(r));

/** A database whose cancel request answers only when the test says so, and that writes down the order of what it receives. */
function fake(onQuery: () => Promise<unknown>) {
  const log: string[] = [];
  let answerCancel: (ok: boolean) => void = () => {};
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: (q: TemplateStringsArray | string) => (Array.isArray(q) ? Promise.resolve([{ pid: 42, started: '2026-01-01' }]) : onQuery()),
  };
  const prisma = {
    withOrg: async (_org: string, fn: (t: typeof tx) => Promise<unknown>) => {
      try { return await fn(tx); } finally { log.push('transaction end'); }
    },
    $queryRaw: () => {
      log.push('cancel sent');
      return new Promise((resolve, reject) => { answerCancel = (ok) => { log.push('cancel answered'); if (ok) resolve([]); else reject(new Error('no connection')); }; });
    },
  };
  return { log, store: new PgEventStore(prisma as unknown as PrismaService) as unknown as Runner, answerCancel: (ok: boolean) => answerCancel(ok) };
}

for (const ok of [true, false]) {
  test(`a client that leaves: the transaction ends only after the cancel request has ${ok ? 'answered' : 'failed'}`, async () => {
    const ac = new AbortController();
    // The query ends by itself at the very moment the client leaves: nothing but the cancel request holds the transaction open.
    const db = fake(async () => { ac.abort(); return []; });
    const done = RequestSignal.run(ac.signal, () => db.store.run({ orgId: 'o' }, (r) => r('q')));
    for (let i = 0; i < 20; i++) await tick();
    assert.deepEqual(db.log, ['cancel sent']);
    db.answerCancel(ok);
    await done;
    assert.deepEqual(db.log, ['cancel sent', 'cancel answered', 'transaction end']);
  });
}

test('a client that stays, or leaves once the transaction is over: no cancel request', async () => {
  const ac = new AbortController();
  const db = fake(async () => [1]);
  assert.deepEqual(await RequestSignal.run(ac.signal, () => db.store.run({ orgId: 'o' }, (r) => r('q'))), [1]);
  ac.abort();
  await tick();
  assert.deepEqual(db.log, ['transaction end']);
});
