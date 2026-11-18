// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';

// jsdom's Blob has no stream(): pack() is replaced by a marker "gzip" so the test sees what goes on the wire.
// gate.p, when set, holds the compression until it resolves.
const gate = vi.hoisted(() => ({ p: null as Promise<void> | null }));
vi.mock('../src/util.js', async (orig) => ({ ...(await orig<typeof import('../src/util.js')>()), pack: async (s: string | Blob) => { if (gate.p) await gate.p; return typeof s === 'string' ? new Blob(['GZ' + s]) : s; } }));
// rrweb captures Date.now when it loads: the fake clock must be in place before the import, and stays for the whole file.
vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
const { CHECKOUT_MS, holdTrailingMeta, start } = await import('../src/replay.js');

afterEach(() => { vi.clearAllTimers(); });

const ctx = (posted: (string | Blob)[], beaconed: (string | Blob)[] = [], post?: () => Promise<number>, seqs: { post: number[]; beacon: number[] } = { post: [], beacon: [] }) => ({
  cfg: baseCfg().replay, dropParams: [], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
  nextSeq: (() => { let n = 0; return () => n++; })(),
  post: async (_s: string, n: number, b: string | Blob) => { seqs.post.push(n); posted.push(b); return post ? post() : 202; },
  beacon: (_s: string, n: number, b: string | Blob) => { seqs.beacon.push(n); beaconed.push(b); return true; },
});
const text = async (b: string | Blob) => (typeof b === 'string' ? b : b.text());
const events = async (b: string | Blob) => JSON.parse((await text(b)).replace(/^GZ/, '')).events as { type: number }[];

it('POSTs the compressed body', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: (string | Blob)[] = [];
  const h = start(ctx(posted));
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  expect(posted.length).toBe(1);
  expect(posted[0]).toBeInstanceOf(Blob);
  expect(await text(posted[0])).toMatch(/^GZ\{/);
});

it('takes a full snapshot (checkpoint) every CHECKOUT_MS, in each successive interval', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: (string | Blob)[] = [];
  const h = start(ctx(posted));
  await vi.advanceTimersByTimeAsync(5000);
  const snapshots = async () => (await Promise.all(posted.splice(0).map(events))).flat().filter((e) => e.type === 2).length;
  expect(await snapshots()).toBe(1); // the initial one
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(CHECKOUT_MS / 2);
    document.body.insertAdjacentHTML('beforeend', `<p>${i}a</p>`); // not due yet: no checkpoint
    await vi.advanceTimersByTimeAsync(5000);
    expect(await snapshots()).toBe(0);
    await vi.advanceTimersByTimeAsync(CHECKOUT_MS / 2);
    document.body.insertAdjacentHTML('beforeend', `<p>${i}b</p>`); // an incremental event triggers the checkout once due
    await vi.advanceTimersByTimeAsync(5000);
    expect(await snapshots()).toBe(1);
  }
  h.stop();
});

it('beacon sends queued chunks compressed', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: (string | Blob)[] = [], beaconed: (string | Blob)[] = [], seqs = { post: [] as number[], beacon: [] as number[] };
  let release!: () => void;
  const h = start(ctx(posted, beaconed, () => new Promise<number>((r) => { release = () => r(202); }), seqs));
  await vi.advanceTimersByTimeAsync(5000); // chunk 0 in flight
  document.body.insertAdjacentHTML('beforeend', '<p>a</p>');
  await vi.advanceTimersByTimeAsync(5000); // chunk 1 cut and compressed, queued behind 0
  h.beacon();
  expect(beaconed.length).toBeGreaterThanOrEqual(1);
  expect(beaconed[0]).toBeInstanceOf(Blob);
  expect(await text(beaconed[0])).toMatch(/^GZ/);
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect(posted.length).toBe(1); // chunk 1 went by beacon, not POSTed again
  expect(seqs).toEqual({ post: [0], beacon: [1] }); // the in-flight chunk 0 is not beaconed; 1 goes exactly once
});

it('a chunk still waiting for gzip at page hide goes by beacon (its POST has not started), and is not POSTed afterwards', async () => {
  document.body.innerHTML = '<p>hi</p>';
  let open!: () => void;
  gate.p = new Promise<void>((r) => { open = r; });
  const posted: (string | Blob)[] = [], beaconed: (string | Blob)[] = [], seqs = { post: [] as number[], beacon: [] as number[] };
  const h = start(ctx(posted, beaconed, undefined, seqs));
  await vi.advanceTimersByTimeAsync(5000); // chunk 0 cut, pump() waiting for its compression
  h.beacon();
  expect(seqs.beacon).toEqual([0]);
  expect(typeof beaconed[0]).toBe('string'); // not compressed yet: plain JSON
  gate.p = null; open();
  await vi.advanceTimersByTimeAsync(10);
  h.stop();
  expect(seqs.post).toEqual([]);
});

it('a trailing Meta waits for the next chunk, so it stays with the FullSnapshot that follows it', () => {
  const e = (type: number) => ({ type, timestamp: type });
  expect(holdTrailingMeta([e(3), e(3), e(4)])).toEqual([[e(3), e(3)], e(4)]);
  expect(holdTrailingMeta([e(4), e(2), e(3)])).toEqual([[e(4), e(2), e(3)], undefined]);
  expect(holdTrailingMeta([e(4)])).toEqual([[e(4)], undefined]); // alone: sent, nothing to pair it with in this chunk
});
