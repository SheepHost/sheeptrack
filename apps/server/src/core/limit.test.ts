import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbortedWhileWaiting, BusyError, fairLimiter } from './limit.js';

const opts = { maxQueue: 10, maxQueuePerKey: 10, waitMs: 5000 };
const tick = () => new Promise<void>((r) => setImmediate(r));
/** A job that holds its slot until `release()`, and records when it started. */
function job(log: string[], name: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { release, run: () => { log.push(name); return gate; } };
}

test('fairLimiter: runs at most n at once, and hands slots over round robin between keys', async () => {
  const lim = fairLimiter(1, opts);
  const log: string[] = [];
  const jobs = new Map<string, ReturnType<typeof job>>();
  const submit = (key: string, name: string) => { const j = job(log, name); jobs.set(name, j); return lim(key, j.run); };
  const all = [submit('a', 'a1'), submit('a', 'a2'), submit('a', 'a3'), submit('b', 'b1'), submit('c', 'c1')];
  await tick();
  assert.deepEqual(log, ['a1']);
  for (const name of ['a1', 'a2', 'b1', 'c1', 'a3']) {
    // the next one in turn starts only when the previous one is done
    const before = log.length;
    jobs.get(name)!.release();
    await tick(); await tick();
    if (name !== 'a3') assert.equal(log.length, before + 1, `after ${name}`);
  }
  await Promise.all(all);
  // a's third query does not run before b and c got a turn
  assert.deepEqual(log, ['a1', 'a2', 'b1', 'c1', 'a3']);
  assert.deepEqual(lim.stats(), { active: 0, queued: 0 });
});

test('fairLimiter: the queue is bounded in total and per key, and refusals do not leak slots', async () => {
  const lim = fairLimiter(1, { maxQueue: 3, maxQueuePerKey: 2, waitMs: 5000 });
  const log: string[] = [];
  const hold = job(log, 'hold');
  const running = lim('a', hold.run);
  const queued = [lim('a', async () => 'a2'), lim('a', async () => 'a3')];
  await assert.rejects(lim('a', async () => 'a4'), (e: unknown) => e instanceof BusyError && e.reason === 'key_queue_full');
  const b1 = lim('b', async () => 'b1'); // 3 waiting in total
  await assert.rejects(lim('c', async () => 'c1'), (e: unknown) => e instanceof BusyError && e.reason === 'queue_full');
  assert.deepEqual(lim.stats(), { active: 1, queued: 3 });
  hold.release();
  await running;
  assert.deepEqual(await Promise.all([...queued, b1]), ['a2', 'a3', 'b1']);
  assert.deepEqual(lim.stats(), { active: 0, queued: 0 });
  assert.equal(await lim('a', async () => 'again'), 'again');
});

test('fairLimiter: a waiting call times out and leaves the queue; the slot still goes to the next', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lim = fairLimiter(1, { maxQueue: 10, maxQueuePerKey: 10, waitMs: 1000 });
  const hold = job([], 'hold');
  const running = lim('a', hold.run);
  const late = lim('b', async () => 'late');
  const rejected = assert.rejects(late, (e: unknown) => e instanceof BusyError && e.reason === 'wait_timeout');
  t.mock.timers.tick(999);
  assert.equal(lim.stats().queued, 1, 'just under the limit: still waiting');
  t.mock.timers.tick(1);
  await rejected;
  assert.deepEqual(lim.stats(), { active: 1, queued: 0 });
  hold.release();
  await running;
  assert.deepEqual(lim.stats(), { active: 0, queued: 0 });
});

test('fairLimiter: an aborted signal removes the call from the queue, before or during the wait', async () => {
  const lim = fairLimiter(1, opts);
  const hold = job([], 'hold');
  const running = lim('a', hold.run);
  const ac = new AbortController();
  let ran = false;
  const waiting = lim('b', async () => { ran = true; }, ac.signal);
  const next = lim('c', async () => 'c');
  ac.abort();
  await assert.rejects(waiting, AbortedWhileWaiting);
  await assert.rejects(lim('d', async () => { ran = true; }, AbortSignal.abort()), AbortedWhileWaiting, 'already aborted: never queued');
  assert.deepEqual(lim.stats(), { active: 1, queued: 1 });
  hold.release();
  await running;
  assert.equal(await next, 'c');
  assert.equal(ran, false);
  assert.deepEqual(lim.stats(), { active: 0, queued: 0 });
});

test('fairLimiter: a failing job frees its slot', async () => {
  const lim = fairLimiter(1, opts);
  await assert.rejects(lim('a', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await lim('a', async () => 1), 1);
  assert.deepEqual(lim.stats(), { active: 0, queued: 0 });
});
