import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, lazyLoad, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

// One test, one init: the listeners of an SDK instance stay on `window` for the whole file.
beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('hostile 100 KB messages and stacks do not freeze the page (normalisation is quadratic: inputs are capped first); odd rejection reasons do not throw', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: false });
  await tick(10);
  // 100 KB: the unbounded normalisation took ~10 s on `a.a.a.…`; the bound is far above the capped time, far below the old one
  const hostile = ['a.'.repeat(50_000), 'a-'.repeat(50_000), 'a.a-'.repeat(25_000), 'http://' + 'a.'.repeat(50_000), '?token='.repeat(14_000), 'a:'.repeat(50_000)];
  const spaces = 'at a' + ' '.repeat(100_000) + 'b'; // the V8 frame regex backtracks quadratically on a whitespace run (23 s at 100 000 characters, uncapped)
  const t0 = performance.now();
  dispatchEvent(new ErrorEvent('error', { message: 'x', error: Object.assign(new TypeError('x'), { stack: `TypeError: x\n${spaces}\n    at y (f.js:1:1)` }) }));
  for (const h of hostile) {
    dispatchEvent(new ErrorEvent('error', { message: h, error: Object.assign(new TypeError(h), { stack: `TypeError: x\n    at ${h} (${h}.js:1:1)\n    at ${h}`.slice(0, 100_000) }) }));
  }
  await lazyLoad(); // the fingerprint code loads on the first error, then handles the queued ones: the time below includes that work
  expect(performance.now() - t0).toBeLessThan(3500);

  const reject = (reason: unknown) => dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
  expect(() => { reject({ name: 'Odd', message: { a: 1 } }); reject(undefined); reject(null); reject(42); reject({ name: 'N'.repeat(300), message: 'm' }); }).not.toThrow();
  // differ only after the 500th character: the server, which caps the message at 500, cannot tell them apart either
  for (const tail of ['AAA', 'BBB']) dispatchEvent(new ErrorEvent('error', { message: 'x'.repeat(500) + tail, error: new Error('x'.repeat(500) + tail) }));
  await lazyLoad();
  await tick(5000);

  const errs = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$error');
  expect(errs.length).toBe(1 + hostile.length + 5 + 2);
  for (const e of errs) {
    expect(e.props.message.length).toBeLessThanOrEqual(500);
    expect(e.props.stack.length).toBeLessThanOrEqual(4000);
    expect(e.props.type.length).toBeLessThanOrEqual(100);
    expect(e.props.fingerprint).toMatch(/^[0-9a-f]+$/);
  }
  expect(errs[1 + hostile.length + 4].props.type.length).toBe(100);
  expect(errs[1 + hostile.length + 5].props.fingerprint).toBe(errs[1 + hostile.length + 6].props.fingerprint);
});
