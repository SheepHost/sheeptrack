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
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

it('back / forward (popstate): the scroll depth goes to the page that was left, not to the one shown', async () => {
  const be = mockFetch(baseCfg());
  const d = document.documentElement;
  Object.defineProperty(d, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(d, 'clientHeight', { value: 500, configurable: true });
  vi.spyOn(navigator, 'sendBeacon').mockReturnValue(false);
  history.replaceState(null, '', '/article');
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', vitals: false, errors: false, network: false, console: false });
  await tick(10);
  Object.defineProperty(window, 'scrollY', { value: 1500, configurable: true });
  dispatchEvent(new Event('scroll'));
  await vi.advanceTimersByTimeAsync(50);
  // the browser has already changed the URL (and may have scrolled) when popstate fires
  History.prototype.replaceState.call(history, null, '', '/home'); // the unpatched one: the SDK sees only the popstate
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  dispatchEvent(new PopStateEvent('popstate'));
  await tick(6000);
  const s = be.calls.flatMap((c) => c.body?.batch ?? []).filter((e: any) => e.event === '$scroll_depth');
  expect(s[0].props.url).toContain('/article');
  expect(s[0].props.max_pct).toBe(100);
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
});

it('clicks: document coordinates, except on fixed elements (viewport coordinates: they sit at the top of the page snapshot)', async () => {
  const be = mockFetch(baseCfg());
  const d = document.documentElement;
  Object.defineProperty(d, 'scrollHeight', { value: 3000, configurable: true });
  Object.defineProperty(d, 'scrollWidth', { value: 1280, configurable: true });
  vi.spyOn(navigator, 'sendBeacon').mockReturnValue(false);
  document.body.innerHTML = '<header style="position:fixed;top:0"><button id="cart">cart</button></header><main><button id="buy">buy</button></main>';
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', vitals: false, errors: false, network: false, console: false, frustration: false });
  await tick(10);
  Object.defineProperty(window, 'scrollY', { value: 1200, configurable: true });
  const click = (id: string, x: number, y: number) => {
    const e = new MouseEvent('click', { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'isTrusted', { value: true });
    document.getElementById(id)!.dispatchEvent(e);
  };
  click('buy', 300, 400);
  click('cart', 160, 30);
  await tick(6000);
  const c = be.calls.flatMap((x) => x.body?.batch ?? []).filter((e: any) => e.event === '$autocapture');
  // SDK instances loaded by earlier tests still listen: keep one copy of each click
  expect([...new Set(c.map((e: any) => JSON.stringify([e.props.selector, e.props.x, e.props.y])))].map((j) => JSON.parse(j))).toEqual([['button#buy', 300, 1600], ['button#cart', 160, 30]]);
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  document.body.innerHTML = '';
});
