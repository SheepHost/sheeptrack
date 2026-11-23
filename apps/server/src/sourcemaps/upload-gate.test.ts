import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastValueFrom, of, Subject } from 'rxjs';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { config } from '../config.js';
import { MAX_WAITING, UploadGate } from './upload-gate.js';

const handler = (done: Subject<string>, track: { running: number; peak: number }) => ({
  handle: () => { track.running++; track.peak = Math.max(track.peak, track.running); return done; },
});

test('upload gate: never more than the configured uploads at once, the others wait and then all complete', async () => {
  const gate = new UploadGate();
  const n = config.sourcemapUploadConcurrency;
  const track = { running: 0, peak: 0 };
  const subjects = Array.from({ length: n * 3 }, () => new Subject<string>());
  const results = subjects.map((s) => lastValueFrom(gate.intercept({} as never, { handle: () => handler(s, track).handle() } as never) as never as ReturnType<typeof of>));
  await new Promise((r) => setImmediate(r));
  assert.equal(track.running, n, 'only n handlers started');
  for (const s of subjects) { await new Promise((r) => setImmediate(r)); s.next('ok'); s.complete(); track.running--; }
  assert.equal((await Promise.all(results)).length, n * 3);
  assert.equal(track.peak, n);
});

test('upload gate: a failing upload frees its slot, a full queue is refused with a 429', async () => {
  const gate = new UploadGate();
  const n = config.sourcemapUploadConcurrency;
  const hold = Array.from({ length: n }, () => new Subject<string>());
  const track = { running: 0, peak: 0 };
  const running = hold.map((s) => lastValueFrom(gate.intercept({} as never, handler(s, track) as never) as never as ReturnType<typeof of>).catch((e: Error) => e));
  await new Promise((r) => setImmediate(r));
  const waiting = Array.from({ length: MAX_WAITING }, () => { const s = new Subject<string>(); return { s, p: lastValueFrom(gate.intercept({} as never, handler(s, track) as never) as never as ReturnType<typeof of>).catch((e: Error) => e) }; });
  assert.throws(() => gate.intercept({} as never, handler(new Subject(), track) as never), TooManyRequestsException, 'one more than the queue holds');
  hold[0].error(new Error('boom'));
  assert.equal(((await running[0]) as Error).message, 'boom');
  await new Promise((r) => setImmediate(r));
  assert.equal(track.running, n + 1, 'n started, then the slot of the failed one went to the first waiting upload');
  for (const s of hold.slice(1)) { s.next('x'); s.complete(); }
  for (const w of waiting) { await new Promise((r) => setImmediate(r)); w.s.next('x'); w.s.complete(); }
  await Promise.all([...running.slice(1), ...waiting.map((w) => w.p)]);
});
