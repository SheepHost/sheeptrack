// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';
import { start } from '../src/replay.js';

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
    <a href="/next?email=jane.doe@example.com&ok=1">go</a>`;
  const chunks: string[] = [];
  const h = start({
    cfg: baseCfg().replay, dropParams: ['token', 'email'], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
    nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s, _n, json) => { chunks.push(json); return 202; }, beacon: (_s, _n, j) => { chunks.push(j); },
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
  nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s: string, _n: number, json: string) => { chunks.push(json); return 202; }, beacon: (_s: string, _n: number, j: string) => { beacons.push(j); },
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
