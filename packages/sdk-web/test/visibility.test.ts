// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restoreHistory, useTimers, baseCfg, load, mockFetch, tick } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };

describe('replay in a hidden tab', () => {
  it('stops recording while hidden and resumes when visible again', async () => {
    vi.stubGlobal('CompressionStream', undefined); // jsdom's Blob has no stream()
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn();
    const replays = () => be.calls.filter((c) => c.url.includes('/replay/')).length;
    for (let i = 0; i < 40 && !replays(); i++) await tick(1000); // lazy rrweb import is real I/O
    expect(replays()).toBeGreaterThan(0);
    const vis = (v: string) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };
    vis('hidden');
    await tick(10);
    const n = replays();
    for (let i = 0; i < 3; i++) { document.body.insertAdjacentHTML('beforeend', `<p>${i}</p>`); await tick(6000); }
    expect(replays()).toBe(n);
    vis('visible');
    await tick(6000);
    expect(replays()).toBeGreaterThan(n);
    delete (document as any).visibilityState;
  });
});
