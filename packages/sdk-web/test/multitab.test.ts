// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
const seqs = (be: ReturnType<typeof mockFetch>) => be.calls.filter((c) => c.url.includes('/replay/')).map((c) => Number(new URL(c.url).searchParams.get('seq')));

it('two tabs of one session do not reuse replay chunk numbers: the counter is re-read from pt_s before each chunk', async () => {
  vi.stubGlobal('CompressionStream', undefined); // jsdom's Blob has no stream()
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  for (let i = 0; i < 40 && !seqs(be).length; i++) await tick(1000); // lazy rrweb import is real I/O
  expect(seqs(be).length).toBeGreaterThan(0);
  const stored = JSON.parse(localStorage.getItem('pt_s')!);
  // the other tab sent chunks up to 49 of this very session and saved the counter
  localStorage.setItem('pt_s', JSON.stringify({ ...stored, n: 50 }));
  const before = seqs(be).length;
  document.body.insertAdjacentHTML('beforeend', '<p>new</p>');
  await tick(6000);
  const after = seqs(be).slice(before);
  expect(after.length).toBeGreaterThan(0);
  expect(Math.min(...after)).toBeGreaterThanOrEqual(50);
  expect(JSON.parse(localStorage.getItem('pt_s')!).n).toBeGreaterThan(50);
});

it('a lower counter in storage (a stale write) never rewinds the numbers', async () => {
  vi.stubGlobal('CompressionStream', undefined);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  for (let i = 0; i < 40 && !seqs(be).length; i++) await tick(1000);
  document.body.insertAdjacentHTML('beforeend', '<p>a</p>');
  await tick(6000);
  const stored = JSON.parse(localStorage.getItem('pt_s')!);
  const used = Math.max(...seqs(be));
  localStorage.setItem('pt_s', JSON.stringify({ ...stored, n: 0 }));
  const before = seqs(be).length;
  document.body.insertAdjacentHTML('beforeend', '<p>b</p>');
  await tick(6000);
  const after = seqs(be).slice(before);
  expect(after.length).toBeGreaterThan(0);
  expect(Math.min(...after)).toBeGreaterThan(used);
});

it('saving the queue never rewinds the counter of the session: another tab stored n=50, this tab captures an event, the next chunk is not a duplicate', async () => {
  vi.stubGlobal('CompressionStream', undefined);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  for (let i = 0; i < 40 && !seqs(be).length; i++) await tick(1000);
  expect(seqs(be).length).toBeGreaterThan(0);
  const stored = JSON.parse(localStorage.getItem('pt_s')!);
  localStorage.setItem('pt_s', JSON.stringify({ ...stored, n: 50 })); // the other tab sent chunks up to 49
  sdk.track('x'); // its 1 s save (saveQ) used to write this tab's own, lower counter back over the 50
  await tick(1500);
  expect(JSON.parse(localStorage.getItem('pt_s')!).n).toBeGreaterThanOrEqual(50);
  const before = seqs(be).length;
  document.body.insertAdjacentHTML('beforeend', '<p>new</p>');
  await tick(6000);
  const after = seqs(be).slice(before);
  expect(after.length).toBeGreaterThan(0);
  expect(Math.min(...after)).toBeGreaterThanOrEqual(50);
});

it('a corrupted counter in storage (not a number) is ignored, and another session in storage is never merged', async () => {
  vi.stubGlobal('CompressionStream', undefined);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  for (let i = 0; i < 40 && !seqs(be).length; i++) await tick(1000);
  const stored = JSON.parse(localStorage.getItem('pt_s')!);
  localStorage.setItem('pt_s', JSON.stringify({ ...stored, n: 'abc' }));
  sdk.track('x');
  await tick(1500);
  expect(typeof JSON.parse(localStorage.getItem('pt_s')!).n).toBe('number');
  expect(Number.isInteger(JSON.parse(localStorage.getItem('pt_s')!).n)).toBe(true);
  localStorage.setItem('pt_s', JSON.stringify({ ...stored, id: 'another-session', n: 70 }));
  sdk.track('y');
  await tick(1500);
  expect(JSON.parse(localStorage.getItem('pt_s')!).id).toBe(stored.id); // this tab's session, with its own counter
  expect(JSON.parse(localStorage.getItem('pt_s')!).n).toBeLessThan(70);
});

it('a tab idle past the session timeout joins the session another tab kept alive instead of starting its own', async () => {
  vi.stubGlobal('CompressionStream', undefined);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  sdk.track('a');
  await tick(6000);
  const first = be.calls.flatMap((c) => c.body?.batch ?? []).find((e: any) => e.event === 'a').session_id;
  // 40 min later, another tab has been active in the same session until a minute ago
  vi.setSystemTime(Date.now() + 40 * 60e3);
  const s = JSON.parse(localStorage.getItem('pt_s')!);
  expect(s.id).toBe(first);
  localStorage.setItem('pt_s', JSON.stringify({ ...s, t: Date.now() - 60e3 }));
  sdk.track('b');
  await tick(6000);
  const second = be.calls.flatMap((c) => c.body?.batch ?? []).find((e: any) => e.event === 'b').session_id;
  expect(second).toBe(first);
});

it('...and starts a new one when nobody kept it alive', async () => {
  vi.stubGlobal('CompressionStream', undefined);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', opts);
  sdk.optIn();
  sdk.track('a');
  await tick(6000);
  const first = be.calls.flatMap((c) => c.body?.batch ?? []).find((e: any) => e.event === 'a').session_id;
  vi.setSystemTime(Date.now() + 40 * 60e3);
  sdk.track('b');
  await tick(6000);
  const second = be.calls.flatMap((c) => c.body?.batch ?? []).find((e: any) => e.event === 'b').session_id;
  expect(second).not.toBe(first);
});
