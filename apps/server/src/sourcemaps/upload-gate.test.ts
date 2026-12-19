import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { lastValueFrom, type Observable, Subject } from 'rxjs';
import { TenantContext } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { MAX_WAITING, MAX_WAITING_PER_KEY, UploadGate } from './upload-gate.js';

const tick = () => new Promise((r) => setImmediate(r));

/** An upload as the gate sees it: `done` ends it, `started` counts the handlers that actually began. */
function harness(gate: UploadGate, keyId = 'k1') {
  const stats = { started: 0, destroyed: 0 };
  return {
    stats,
    start() {
      const done = new Subject<string>();
      const req = { destroy: () => { stats.destroyed++; done.error(new Error('aborted')); } };
      const ctx = { switchToHttp: () => ({ getRequest: () => req }) };
      const result = TenantContext.run(() => {
        TenantContext.set({ principal: { kind: 'api_key', id: keyId } });
        return lastValueFrom(gate.intercept(ctx as never, { handle: () => { stats.started++; return done; } } as never) as Observable<string>).catch((e: Error) => e);
      });
      return { done, result };
    },
  };
}
const finish = async (u: { done: Subject<string>; result: Promise<unknown> }) => { u.done.next('ok'); u.done.complete(); return u.result; };

test('upload gate: at most `concurrency` uploads at once across keys, the others wait and then all complete', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 3, perKey: 3, timeoutMs: 60_000 });
  const h = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((k) => harness(gate, k));
  const ups = h.map((x) => x.start());
  await tick();
  assert.equal(h.reduce((n, x) => n + x.stats.started, 0), 3);
  for (const u of ups) { await tick(); await finish(u); }
  assert.equal(h.reduce((n, x) => n + x.stats.started, 0), 7, 'every upload ran in the end');
});

test('upload gate: one key cannot take more than `perKey` slots, another key still gets one', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 4, perKey: 2, timeoutMs: 60_000 });
  const a = harness(gate, 'a');
  const aUps = [a.start(), a.start(), a.start(), a.start()];
  await tick();
  assert.equal(a.stats.started, 2, 'key a is held to 2 although 4 slots are free');
  const b = harness(gate, 'b');
  const bUp = b.start();
  await tick();
  assert.equal(b.stats.started, 1, 'key b is not starved by key a');
  await finish(aUps[0]); await tick();
  assert.equal(a.stats.started, 3, 'a finished upload hands its slot to the next of the same key');
  for (const u of [...aUps.slice(1), bUp]) { await tick(); await finish(u); }
  assert.equal(a.stats.started, 4);
});

test('upload gate: a slow client is cut after the deadline and its slot goes to the next upload', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 1, perKey: 1, timeoutMs: 30 });
  const h = harness(gate);
  const slow = h.start();
  const next = h.start();
  await tick();
  assert.equal(h.stats.started, 1);
  const r = await slow.result;
  assert.equal((r as Error).message, 'aborted');
  assert.equal(h.stats.destroyed, 1, 'the request was destroyed');
  await tick();
  assert.equal(h.stats.started, 2, 'the waiting upload got the slot');
  assert.equal(await finish(next), 'ok');
  assert.equal(h.stats.destroyed, 1, 'a finished upload is not cut afterwards');
});

test('upload gate: a failing upload frees its slot, a full queue is refused with a 429, per-key entries are cleaned up', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 1, perKey: 1, timeoutMs: 60_000 });
  const started = { n: 0 };
  // One key each: the global queue fills while no key reaches its own cap.
  const hs = Array.from({ length: 1 + MAX_WAITING }, (_, i) => { const h = harness(gate, `key${i}`); return { h, u: h.start() }; });
  await tick();
  assert.throws(() => harness(gate, 'one-more').start(), TooManyRequestsException, 'one more than the queue holds');
  hs[0].u.done.error(new Error('boom'));
  assert.equal(((await hs[0].u.result) as Error).message, 'boom');
  await tick();
  started.n = hs.reduce((n, x) => n + x.h.stats.started, 0);
  assert.equal(started.n, 2, 'the slot of the failed one went to the first waiting upload');
  for (const x of hs.slice(1)) { await tick(); await finish(x.u); }
  await tick();
  assert.equal((gate as unknown as { perKey: Map<string, unknown> }).perKey.size, 0, 'no entry left once every upload is done');
});

test('upload gate: one key fills only its own share of the queue, whatever the free slots; others are still admitted', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 8, perKey: 2, timeoutMs: 60_000 });
  const a = harness(gate, 'a');
  const ups = Array.from({ length: 2 + MAX_WAITING_PER_KEY }, () => a.start());
  await tick();
  assert.equal(a.stats.started, 2, 'held to its own 2 although 6 global slots are free');
  assert.throws(() => a.start(), TooManyRequestsException, 'the per-key queue is full');
  const b = harness(gate, 'b');
  const bUp = b.start();
  await tick();
  assert.equal(b.stats.started, 1, 'another key is not affected');
  for (const u of [...ups, bUp]) { await tick(); await finish(u); }
});

test('upload gate: an upload whose client left while it waited is dropped without reading it', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 1, perKey: 1, timeoutMs: 60_000 });
  const stats = { started: 0 };
  const run = (req: { destroyed?: boolean; destroy?: () => void }) => TenantContext.run(() => {
    TenantContext.set({ principal: { kind: 'api_key', id: 'k' } });
    const done = new Subject<string>();
    const result = lastValueFrom(gate.intercept({ switchToHttp: () => ({ getRequest: () => req }) } as never, { handle: () => { stats.started++; return done; } } as never) as Observable<string>, { defaultValue: 'dropped' });
    return { done, result };
  });
  const first = run({});
  const gone = { destroyed: false };
  const waiting = run(gone);
  await tick();
  gone.destroyed = true;
  first.done.next('ok'); first.done.complete();
  await first.result;
  assert.equal(await waiting.result, undefined, 'dropped');
  assert.equal(stats.started, 1, 'its handler never ran');
  // A body read in full before the gate (JSON, not multipart) is destroyed as well once consumed: its handler still answers it.
  const consumed = run({ destroyed: true, readableEnded: true } as never);
  await tick();
  consumed.done.next('answered'); consumed.done.complete();
  assert.equal(await consumed.result, 'answered');
  assert.equal(stats.started, 2);
});

test('upload gate: with the global pool saturated by others, a new key still queues at most MAX_WAITING_PER_KEY uploads', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 2, perKey: 2, timeoutMs: 60_000 });
  const busy = [harness(gate, 'x'), harness(gate, 'y')].map((h) => h.start());
  await tick();
  const k = harness(gate, 'k');
  const ups = Array.from({ length: MAX_WAITING_PER_KEY }, () => k.start());
  await tick();
  assert.equal(k.stats.started, 0, 'all of them wait: no global slot is free');
  assert.throws(() => k.start(), TooManyRequestsException, 'the 33rd waiting upload of the key is refused, not the 35th');
  for (const u of busy) { await tick(); await finish(u); }
  for (const u of ups) { await tick(); await finish(u); }
  assert.equal(k.stats.started, MAX_WAITING_PER_KEY);
});

/** A request that is an event emitter, as the real one: `end` is what multer waits for when it reads the body. */
function streamHarness(gate: UploadGate, readableEnded = false) {
  const req = Object.assign(new EventEmitter(), { readableEnded, destroyed: false, destroy: () => { req.destroyed = true; done.error(new Error('aborted')); } });
  const done = new Subject<string>();
  const ctx = { switchToHttp: () => ({ getRequest: () => req }) };
  const result = TenantContext.run(() => {
    TenantContext.set({ principal: { kind: 'api_key', id: 'k1' } });
    return lastValueFrom(gate.intercept(ctx as never, { handle: () => done } as never) as Observable<string>).catch((e: Error) => e);
  });
  return { req, done, result };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('upload gate: the deadline covers the body read only: once the body has ended, a slow S3 write / database call is not cut', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 1, perKey: 1, timeoutMs: 30 });
  const u = streamHarness(gate);
  await tick();
  u.req.emit('end'); // multer consumed the whole body, the handler is now writing
  await sleep(90); // three deadlines later
  assert.equal(u.req.destroyed, false, 'not destroyed after the body ended');
  u.done.next('stored'); u.done.complete();
  assert.equal(await u.result, 'stored');
});

test('upload gate: a body that never ends is still cut, and a request whose body already ended is never armed', async () => {
  const gate = new UploadGate();
  gate.configure({ concurrency: 2, perKey: 2, timeoutMs: 30 });
  const slow = streamHarness(gate);
  const ended = streamHarness(gate, true);
  await sleep(90);
  assert.equal(slow.req.destroyed, true, 'the read exceeded the deadline');
  assert.equal(((await slow.result) as Error).message, 'aborted');
  assert.equal(ended.req.destroyed, false);
  ended.done.next('ok'); ended.done.complete();
  assert.equal(await ended.result, 'ok');
  assert.equal(slow.req.listenerCount('end'), 0, 'no listener left on a finished request');
  assert.equal(ended.req.listenerCount('end'), 0);
});
