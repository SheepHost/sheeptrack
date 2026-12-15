// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, consentCfg, isolateListeners, load, mockFetch, tick, until, useTimers } from './helpers.js';

// The recorder itself is not under test: only whether the core decides to start it.
const start = vi.hoisted(() => vi.fn(() => ({ stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), beacon: vi.fn() })));
vi.mock('../src/replay.js', () => ({ start }));

isolateListeners();
beforeEach(() => { localStorage.clear(); start.mockClear(); useTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A session outside the replay sample rate (0), full consent: only a trigger can start the recorder. */
async function sdk(triggers: unknown) {
  mockFetch(baseCfg({ replay: { ...baseCfg().replay, sample_rate: 0, triggers } as never, consent: consentCfg() }));
  localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true, replay: true } }));
  const m = await load();
  m.init('pk_test', { host: 'https://h.example', autocapture: false, pageviews: false, errors: false });
  await tick();
  return m;
}
const started = async () => { await until(() => start.mock.calls.length > 0, 300); return start.mock.calls.length > 0; };

it('a listed event starts replay outside the sample rate, another one does not', async () => {
  const m = await sdk({ events: ['checkout'] });
  m.track('check');
  expect(await started()).toBe(false);
  m.track('checkout');
  expect(await started()).toBe(true);
});

it('a malformed trigger list is ignored: a string `events` does not substring-match, a non-true on_error does not fire (same as Android)', async () => {
  const m = await sdk({ events: 'checkout', on_error: 'yes', url_patterns: 'x' });
  m.track('check');
  m.track('$error');
  expect(await started()).toBe(false);
});

it('on_error: true fires on $error', async () => {
  const m = await sdk({ on_error: true });
  m.track('$error');
  expect(await started()).toBe(true);
});
