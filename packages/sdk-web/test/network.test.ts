// Retries: the config is fetched again after a failure, every sleeping retry wakes up on 'online', a huge Retry-After is capped.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseCfg, consentCfg, isolateListeners, load, tick, until, useTimers } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
isolateListeners();
beforeEach(() => { useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

type Answer = { status: number; headers?: Record<string, string> } | 'reject';
/** Backend whose answer per path is decided by the test, and which records every call. */
function backend(answer: (path: string, n: number) => Answer, cfg = baseCfg()) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = new URL(String(url)).pathname;
    const n = calls.filter((c) => c === path).length;
    calls.push(path);
    const a = answer(path, n);
    if (a === 'reject') throw new TypeError('offline');
    if (path.endsWith('/config')) return a.status === 200 ? new Response(JSON.stringify(cfg)) : new Response('', { status: a.status });
    return new Response('{}', { status: a.status, headers: a.headers });
  }));
  return { calls, count: (p: string) => calls.filter((c) => c === p).length };
}

describe('the config fetch', () => {
  it('a failure is retried later, not forgotten: events tracked meanwhile go out once the config is there', async () => {
    let up = false;
    const be = backend((p) => (p.endsWith('/config') && !up ? 'reject' : { status: p.endsWith('/config') ? 200 : 202 }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('early');
    await tick(60_000); // two rounds of 5 attempts are over; still down
    expect(be.count('/i/v1/events')).toBe(0);
    up = true;
    await tick(80_000); // the next round (60 s after the second)
    await until(() => be.count('/i/v1/events') > 0);
    expect(be.count('/i/v1/events')).toBe(1);
  });

  it("an 'online' event retries it at once", async () => {
    let up = false;
    const be = backend((p) => (p.endsWith('/config') && !up ? { status: 503 } : { status: p.endsWith('/config') ? 200 : 202 }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(40_000);
    sdk.track('x');
    up = true;
    dispatchEvent(new Event('online'));
    await tick(10);
    await tick(5000);
    await until(() => be.count('/i/v1/events') > 0);
    expect(be.count('/i/v1/events')).toBe(1);
  });

  it('a config that is not a valid object is a failure too (and retried), not a half-started SDK', async () => {
    let n = 0;
    const be = backend(() => ({ status: 200 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      be.calls.push(new URL(String(url)).pathname);
      return String(url).includes('/config') ? new Response(n++ === 0 ? '[1]' : JSON.stringify(baseCfg())) : new Response('{}', { status: 202 });
    }));
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.track('x');
    await tick(40_000);
    await until(() => be.calls.includes('/i/v1/events'));
    expect(be.calls.filter((c) => c === '/i/v1/config').length).toBeGreaterThanOrEqual(2);
    expect(be.calls).toContain('/i/v1/events');
  });
});

describe('retries', () => {
  it('Retry-After of a day is capped at 5 minutes', async () => {
    const be = backend((p, n) => (p.endsWith('/events') && n === 0 ? { status: 429, headers: { 'retry-after': '86400' } } : { status: p.endsWith('/config') ? 200 : 202 }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(5000);
    await until(() => be.count('/i/v1/events') >= 1);
    await tick(5 * 60_000 + 1000);
    await until(() => be.count('/i/v1/events') >= 2);
    expect(be.count('/i/v1/events')).toBe(2);
  });

  it("'online' wakes every sleeping retry, not only the last one that went to sleep", async () => {
    let down = true;
    const be = backend((p) => (p.endsWith('/config') ? { status: 200 } : down ? { status: 503, headers: { 'retry-after': '200' } } : { status: 202 }), baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn(); // the proof retries (503, 200 s)
    await tick(10);
    sdk.track('x'); // the events wait for the proof; once it goes through they retry as well
    await tick(5000);
    expect(be.count('/i/v1/consent')).toBe(1);
    down = false;
    dispatchEvent(new Event('online'));
    await tick(50);
    await until(() => be.count('/i/v1/consent') >= 2);
    expect(be.count('/i/v1/consent')).toBe(2); // woke up long before its 200 s
    await tick(6000);
    await until(() => be.count('/i/v1/events') >= 1);
    expect(be.count('/i/v1/events')).toBeGreaterThanOrEqual(1);
  });
});
