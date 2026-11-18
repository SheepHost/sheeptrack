// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';
import { cleanSrcset, start } from '../src/replay.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const SECRETS = ['hunter2-P@ss', 'jane.doe@example.com', '4111111111111111', 'tok_live_SECRET', 'SSN-123-45-6789', 'private note'];

it('SEC-02: no sensitive value appears in recorded chunks', async () => {
  document.body.innerHTML = `
    <form action="/login?token=tok_live_SECRET&page=2">
      <input type="password" value="hunter2-P@ss">
      <input type="email" value="jane.doe@example.com">
      <input type="text" name="card" autocomplete="cc-number" value="4111111111111111">
      <input type="hidden" name="csrf_token" value="tok_live_SECRET">
      <textarea>private note</textarea>
      <select><option selected>SSN-123-45-6789</option></select>
    </form>
    <p data-pt-mask>SSN-123-45-6789</p><div data-pt-block>jane.doe@example.com</div>
    <a href="/next?email=jane.doe@example.com&ok=1">go</a><div contenteditable><p>private note</p></div>`;
  const chunks: string[] = [];
  const h = start({
    cfg: baseCfg().replay, dropParams: ['token', 'email'], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
    nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s, _n, b) => { chunks.push(typeof b === 'string' ? b : await b.text()); return 202; }, beacon: (_s, _n, j) => { chunks.push(j as string); return true; }, // no stream() here: gzip fails, bodies go as plain-text Blobs
  });
  // typing after the snapshot goes through the incremental input event
  const pw = document.querySelector<HTMLInputElement>('input[type=password]')!;
  pw.value = 'hunter2-P@ss'; pw.dispatchEvent(new Event('input', { bubbles: true }));
  document.body.insertAdjacentHTML('beforeend', '<input type="email" value="jane.doe@example.com">');
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  expect(chunks.length).toBeGreaterThan(0);
  expect(JSON.parse(chunks[0])).toMatchObject({ distinct_id: 'anon_1', consent: { categories: { replay: true } } });
  for (const s of SECRETS) expect(all, s).not.toContain(s);
  expect(all).toContain('/next?ok=1'); // URL params are cleaned, the rest is kept
});

const ctxFor = (chunks: string[], beacons: string[] = []) => ({
  cfg: baseCfg().replay, dropParams: ['token'], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
  nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s: string, _n: number, b: string | Blob) => { chunks.push(typeof b === 'string' ? b : await b.text()); return 202; } /* no gzip here: a plain-text Blob */, beacon: (_s: string, _n: number, j: string) => { beacons.push(j); return true; },
});

it('cleans the page href of Meta events', async () => {
  history.replaceState(null, '', '/p?token=PAGE_SECRET&a=1');
  document.body.innerHTML = '<p>hi</p>';
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  expect(chunks.join('')).not.toContain('PAGE_SECRET');
  expect(chunks.join('')).toContain('/p?a=1');
});

it('stop() (consent withdrawn) sends nothing, pause() flushes', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const chunks: string[] = [], beacons: string[] = [];
  const h = start(ctxFor(chunks, beacons));
  h.stop();
  h.beacon();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(chunks).toEqual([]);
  expect(beacons).toEqual([]);
  const c2: string[] = [];
  start(ctxFor(c2)).pause();
  await vi.advanceTimersByTimeAsync(10);
  expect(c2.length).toBe(1);
});

it('a refused beacon keeps the chunk; the chunk being POSTed is neither beaconed nor double-removed', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: number[] = [], beaconed: number[] = [];
  let release!: () => void, accept = false;
  const h = start({
    ...ctxFor([]),
    post: async (_s, n) => { posted.push(n); if (n === 0) await new Promise<void>((r) => { release = r; }); return 202; },
    beacon: (_s, n) => { if (accept) beaconed.push(n); return accept; },
  });
  await vi.advanceTimersByTimeAsync(5000); // chunk 0 (full snapshot) in flight
  document.body.insertAdjacentHTML('beforeend', '<p>a</p>');
  await vi.advanceTimersByTimeAsync(10);
  h.beacon(); // chunk 1 cut, beacon refused (too big): kept
  expect(beaconed).toEqual([]);
  accept = true;
  document.body.insertAdjacentHTML('beforeend', '<p>b</p>');
  await vi.advanceTimersByTimeAsync(10);
  h.beacon(); // 1 and 2 accepted, 0 (in flight) left alone
  expect(beaconed).toEqual([1, 2]);
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect(posted).toEqual([0]); // nothing left to POST: 1 and 2 went by beacon, 0 by POST
});

it('srcset: each candidate made absolute and cleaned, descriptors kept', () => {
  const o = location.origin;
  expect(cleanSrcset('/a-640.webp 640w, https://cdn.example.com/b.webp?token=x&w=2 960w', ['token']))
    .toBe(`${o}/a-640.webp 640w, https://cdn.example.com/b.webp?w=2 960w`);
  // comma without a space between candidates: the second one is still cleaned
  expect(cleanSrcset('/a.webp 1x,/b.webp?token=x 2x,/c.webp?token=y', ['token'])).toBe(`${o}/a.webp 1x, ${o}/b.webp 2x, ${o}/c.webp`);
  expect(cleanSrcset('data:image/png;base64,AAA 1x', ['token'])).toBe('data:image/png;base64,AAA 1x');
});
