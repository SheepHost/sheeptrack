import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, isolateListeners, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

isolateListeners(); // the SDK of the previous test would answer this test's pagehide / popstate with its own page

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
  expect(s).toHaveLength(1); // only the page that was left: /home is still open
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
  document.body.innerHTML = '<header style="position:fixed;top:0"><button id="cart">cart</button></header><main><button id="buy">buy</button></main>'
    + '<div style="transform:translateX(0)"><aside style="position:fixed;top:0"><button id="chat">chat</button></aside></div>';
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
  click('chat', 20, 50); // fixed, but inside a transformed container: it scrolls with the document
  sdk.track('mark');
  await tick(6000);
  const all = be.calls.flatMap((x) => x.body?.batch ?? []);
  const me = all.find((e: any) => e.event === 'mark').distinct_id; // SDK instances loaded by earlier tests still listen
  const c = all.filter((e: any) => e.event === '$autocapture' && e.distinct_id === me);
  expect(c.map((e: any) => [e.props.selector, e.props.x, e.props.y])).toEqual([['button#buy', 300, 1600], ['button#cart', 160, 30], ['button#chat', 20, 1250]]);
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  document.body.innerHTML = '';
});

it('pushState right after a scroll: the page left is measured before the route changes (no stale sample)', async () => {
  const be = mockFetch(baseCfg());
  const d = document.documentElement;
  Object.defineProperty(d, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(d, 'clientHeight', { value: 500, configurable: true });
  vi.spyOn(navigator, 'sendBeacon').mockReturnValue(false);
  history.replaceState(null, '', '/long');
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', vitals: false, errors: false, network: false, console: false });
  await tick(10);
  Object.defineProperty(window, 'scrollY', { value: 1500, configurable: true });
  dispatchEvent(new Event('scroll')); // its measure waits for the next frame
  history.pushState(null, '', '/short'); // before that frame
  Object.defineProperty(d, 'scrollHeight', { value: 800, configurable: true });
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  history.pushState(null, '', '/third'); // again before the next page's first frame
  sdk.track('mark');
  await tick(6000);
  const all = be.calls.flatMap((c) => c.body?.batch ?? []);
  const me = all.find((e: any) => e.event === 'mark').distinct_id;
  const s = all.filter((e: any) => e.event === '$scroll_depth' && e.distinct_id === me);
  expect(s[0].props).toMatchObject({ max_pct: 100, doc_h: 2000 });
  expect(s[0].props.url).toContain('/long');
  expect(s[1].props).toMatchObject({ doc_h: 800 });
  expect(s[1].props.url).toContain('/short');
  Object.defineProperty(d, 'scrollHeight', { value: 2000, configurable: true });
});

const vis = (v: string) => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };
const depths = (be: ReturnType<typeof mockFetch>) => be.calls.flatMap((c) => c.body?.batch ?? []).filter((e: any) => e.event === '$scroll_depth').map((e: any) => e.props);
async function scrollPage(at: number) {
  Object.defineProperty(window, 'scrollY', { value: at, configurable: true });
  dispatchEvent(new Event('scroll'));
  await vi.advanceTimersByTimeAsync(50);
}
// The SDK never removes its global listeners: drop the ones of previous instances so they do not report as well.
const added: [EventTarget, string, any, any][] = [];
for (const t of [window, document]) {
  const orig = t.addEventListener.bind(t);
  t.addEventListener = ((type: string, fn: any, opt?: any) => { added.push([t, type, fn, opt]); return orig(type, fn, opt); }) as any;
}
async function boot() {
  for (const [t, type, fn, opt] of added.splice(0)) t.removeEventListener(type, fn, opt);
  const be = mockFetch(baseCfg());
  const d = document.documentElement;
  Object.defineProperty(d, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(d, 'clientHeight', { value: 500, configurable: true });
  vi.spyOn(navigator, 'sendBeacon').mockReturnValue(false);
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', vitals: false, errors: false, network: false, console: false });
  await tick(10);
  return be;
}
afterEach(() => { delete (document as any).visibilityState; Object.defineProperty(window, 'scrollY', { value: 0, configurable: true }); });

it('a reader who leaves the tab at 40 %, comes back and reads down to 90 % is reported at 90 % too (resumed), not only at 40 %', async () => {
  const be = await boot();
  await scrollPage(300); // (300 + 500) / 2000 = 40 %
  vis('hidden');
  vis('visible');
  await scrollPage(1300); // 90 %
  dispatchEvent(new Event('pagehide'));
  await tick(6000);
  const s = depths(be);
  expect(s.map((p: any) => p.max_pct)).toEqual([40, 90]);
  expect(s[0].resumed).toBeUndefined();
  expect(s[1].resumed).toBe(true);
});

it('hidden then pagehide without further scrolling: still one $scroll_depth per page view', async () => {
  const be = await boot();
  await scrollPage(300);
  vis('hidden');
  vis('visible');
  vis('hidden'); // back and forth without scrolling deeper
  dispatchEvent(new Event('pagehide'));
  history.pushState(null, '', '/next');
  await tick(6000);
  const s = depths(be);
  expect(s.filter((p: any) => !String(p.url).includes('/next')).map((p: any) => p.max_pct)).toEqual([40]);
});

it('scrolling back up after the report adds nothing (the max only grows)', async () => {
  const be = await boot();
  await scrollPage(1300);
  vis('hidden');
  vis('visible');
  await scrollPage(0);
  dispatchEvent(new Event('pagehide'));
  await tick(6000);
  expect(depths(be).map((p: any) => p.max_pct)).toEqual([90]);
});

it('a new page view starts from scratch: the report of the next page is not flagged resumed', async () => {
  const be = await boot();
  await scrollPage(300);
  vis('hidden');
  vis('visible');
  history.pushState(null, '', '/next');
  await scrollPage(1300);
  dispatchEvent(new Event('pagehide'));
  await tick(6000);
  const s = depths(be);
  expect(s.map((p: any) => p.max_pct)).toEqual([40, 90]);
  expect(s.every((p: any) => p.resumed === undefined)).toBe(true);
});
