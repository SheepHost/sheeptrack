// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';

// jsdom's Blob has no stream(): pack() is replaced by a marker "gzip" so the test sees what goes on the wire.
vi.mock('../src/util.js', async (orig) => ({ ...(await orig<typeof import('../src/util.js')>()), pack: async (s: string | Blob) => (typeof s === 'string' ? new Blob(['GZ' + s]) : s) }));
// rrweb captures Date.now when it loads: the fake clock must be in place before the import, and stays for the whole file.
vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
const { CHECKOUT_MS, start } = await import('../src/replay.js');

afterEach(() => { vi.clearAllTimers(); });

const ctx = (posted: (string | Blob)[], beaconed: (string | Blob)[] = [], post?: () => Promise<number>) => ({
  cfg: baseCfg().replay, dropParams: [], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
  nextSeq: (() => { let n = 0; return () => n++; })(),
  post: async (_s: string, _n: number, b: string | Blob) => { posted.push(b); return post ? post() : 202; },
  beacon: (_s: string, _n: number, b: string | Blob) => { beaconed.push(b); return true; },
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

it('takes a full snapshot (checkpoint) every CHECKOUT_MS', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: (string | Blob)[] = [];
  const h = start(ctx(posted));
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(CHECKOUT_MS / 2 + 1);
    document.body.insertAdjacentHTML('beforeend', `<p>${i}</p>`); // an incremental event triggers the checkout once due
    await vi.advanceTimersByTimeAsync(10);
  }
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  const all = (await Promise.all(posted.map(events))).map((evs) => evs.some((e) => e.type === 2));
  expect(all[0]).toBe(true);
  expect(all.slice(1).filter(Boolean).length).toBeGreaterThanOrEqual(1);
});

it('beacon sends queued chunks compressed', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: (string | Blob)[] = [], beaconed: (string | Blob)[] = [];
  let release!: () => void;
  const h = start(ctx(posted, beaconed, () => new Promise<number>((r) => { release = () => r(202); })));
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
});
