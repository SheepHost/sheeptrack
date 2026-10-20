import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('emits one $scroll_depth per page view, on navigation and pagehide', async () => {
  const be = mockFetch(baseCfg());
  const d = document.documentElement;
  Object.defineProperty(d, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(d, 'clientHeight', { value: 500, configurable: true });
  vi.spyOn(navigator, 'sendBeacon').mockReturnValue(false); // keeps the events queued so the mock backend sees them
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', vitals: false, errors: false, network: false, console: false });
  await tick(10);
  Object.defineProperty(window, 'scrollY', { value: 750, configurable: true });
  dispatchEvent(new Event('scroll'));
  await vi.advanceTimersByTimeAsync(50);
  history.pushState(null, '', '/next');
  dispatchEvent(new Event('pagehide'));
  dispatchEvent(new Event('pagehide')); // dedup
  await tick(6000);
  const s = be.calls.flatMap((c) => c.body?.batch ?? []).filter((e: any) => e.event === '$scroll_depth');
  expect(s).toHaveLength(2); // one for /, one for /next (pagehide); the duplicate pagehide is ignored
  expect(s[0].props).toMatchObject({ max_pct: 63, doc_h: 2000, viewport_h: 500 });
  expect(s[0].props.url).not.toContain('/next');
  delete (window as any).scrollY;
});
