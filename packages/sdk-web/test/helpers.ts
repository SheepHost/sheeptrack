import { afterEach, beforeEach, vi } from 'vitest';
import type { RemoteConfig } from '@sheeptrack/protocol';

export const baseCfg = (over: Partial<RemoteConfig> = {}): RemoteConfig => ({
  project_id: 'p', environment_default: 'prod', sampling: { events: 1, sessions: 1 },
  replay: { enabled: true, sample_rate: 1, mask: { all_inputs: true, block_selector: '', ignore_url_params: [] } },
  consent: null, flags_etag: 'e', ...over,
});
/** What the SDK keeps in localStorage under pt_cfg: the config and the time it was fetched. */
export const cfgCache = (cfg: unknown, t = Date.now()) => JSON.stringify({ t, c: cfg });
export const consentCfg = (over: object = {}): RemoteConfig['consent'] => ({
  enabled: true, version: 1, exempt_analytics: false, respect_gpc: true, validity_days: 180, regions: 'always',
  categories: [{ key: 'necessary', required: true }, { key: 'analytics', required: false }, { key: 'replay', required: false }, { key: 'personalization', required: false }],
  texts: { en: { title: 'T', body: 'B', accept_all: 'Accept all', reject_all: 'Reject all', customize: 'Customize', save: 'Save', manage: 'Manage', categories: {} } },
  style: {}, ...over,
});

export interface Call { url: string; body: any; raw: Blob | string | undefined; keepalive?: boolean }
/** Fake backend. `respond` can override the status of /events calls. */
export function mockFetch(cfg: RemoteConfig, opts: { flags?: unknown[]; status?: () => number; consentStatus?: () => number; replayStatus?: () => number } = {}) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    activity++;
    const u = String(url);
    if (u.includes('/i/v1/config')) return new Response(JSON.stringify(cfg));
    if (u.includes('/flags/definitions')) return new Response(JSON.stringify({ flags: opts.flags ?? [], etag: 'x' }));
    let body: any; const raw = init?.body as Blob | string | undefined;
    // Compression is transparent here: tests only need the JSON, so decode gzip when present.
    if (raw instanceof Blob) {
      const buf = new Uint8Array(await raw.arrayBuffer());
      const text = buf[0] === 0x1f && buf[1] === 0x8b
        ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
        : new TextDecoder().decode(buf);
      try { body = JSON.parse(text); } catch { /* not json */ }
    }
    calls.push({ url: u, body, raw, keepalive: init?.keepalive });
    activity++;
    if (u.includes('/events') && opts.status) return new Response('', { status: opts.status() });
    if (u.includes('/i/v1/replay/') && opts.replayStatus) return new Response('', { status: opts.replayStatus() });
    if (u.includes('/consent') && opts.consentStatus) return new Response('', { status: opts.consentStatus() });
    return new Response('{"flags":{}}', { status: 202 });
  });
  vi.stubGlobal('fetch', f);
  return { calls, events: () => calls.filter((c) => c.url.includes('/i/v1/events')) };
}

const nav = { push: history.pushState, replace: history.replaceState };
export const restoreHistory = () => { history.pushState = nav.push; history.replaceState = nav.replace; }; // undo the previous instance's patch
export async function load() {
  restoreHistory();
  vi.resetModules();
  return import('../src/index.js');
}
const realTimeout = setTimeout;
/** Bumped on every call to the fake backend and when it has decoded a body: `tick` waits until it stops moving. */
let activity = 0;
/**
 * Advance fake time, then let real I/O (gzip of the batch, decoding in the fake backend) settle: wait until the fake backend saw
 * nothing new for 60 ms, at most 2 s. A fixed 50 ms wait was too short on a busy CI runner.
 * The files that the SDK imports on demand are waited for first: the fingerprint of the first `$error` arriving after the time has
 * moved would leave the error in a batch that nothing sends.
 */
export const tick = async (ms = 0) => {
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(ms);
  for (let quiet = 0, end = performance.now() + 2000; quiet < 3 && performance.now() < end;) {
    const seen = activity;
    await new Promise((r) => realTimeout(r, 20));
    await vi.advanceTimersByTimeAsync(0);
    quiet = activity === seen ? quiet + 1 : 0;
  }
};
/**
 * Waits in real time (fake timers untouched) until `ok()` holds, at most `ms`. For what loads through real I/O, such as the
 * lazily imported consent banner, whose delay depends on the machine: a fixed tick made those tests flaky on a busy runner.
 */
export async function until(ok: () => boolean, ms = 5000) {
  for (const end = performance.now() + ms; !ok() && performance.now() < end;) { await new Promise((r) => realTimeout(r, 20)); await vi.advanceTimersByTimeAsync(0); }
}
/** Waits for the imports in progress, then a real-time pause for the fingerprint file that the first `$error` imports on demand (it is the same module for the rest of the test). */
export const lazyLoad = async () => { await vi.dynamicImportSettled(); await until(() => false, 300); };
export const useTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });

/**
 * The SDK never removes its window listeners (a page has one SDK): call in a test file so that the instances of earlier tests are
 * detached after each test, or they would answer the events of the next one.
 */
export function isolateListeners() {
  const added: [string, any, any][] = [];
  const add = globalThis.addEventListener.bind(globalThis);
  beforeEach(() => { vi.spyOn(globalThis, 'addEventListener').mockImplementation((t: string, l: any, o?: any) => { added.push([t, l, o]); add(t, l, o); }); });
  afterEach(() => { for (const [t, l, o] of added.splice(0)) globalThis.removeEventListener(t, l, o); });
}
