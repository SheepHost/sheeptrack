import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, consentCfg, load, mockFetch, restoreHistory, tick, until, useTimers } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const spies = () => ({ warn: vi.spyOn(console, 'warn').mockImplementation(() => {}), info: vi.spyOn(console, 'info').mockImplementation(() => {}) });
const opts = { host: 'https://st.test', pageviews: false, vitals: false, errors: false, network: false, console: false as const };

async function fresh() {
  const m = await import('../src/hints.js');
  m.resetHints();
}

it('debug: a missing key or host is explained once; without debug nothing is logged', async () => {
  const { warn } = spies();
  const sdk = await load();
  sdk.init('', { ...opts, debug: true });
  sdk.init('', { ...opts, debug: true });
  // The messages load on demand (import of hints.js): wait for them in real time, a busy runner is slow.
  await until(() => warn.mock.calls.length > 0);
  await tick(10);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0][0])).toMatch(/No public key.*Settings > Installation/);
  const sdk2 = await load();
  sdk2.init('pk_x', { host: ' ', debug: true } as any);
  await until(() => warn.mock.calls.some((c) => /No host/.test(String(c[0]))));
  expect(warn.mock.calls.some((c) => /No host/.test(String(c[0])))).toBe(true);
  warn.mockClear();
  const sdk3 = await load();
  sdk3.init('', { ...opts });
  await tick(10);
  expect(warn).not.toHaveBeenCalled();
});

it('debug: a 403 from the server explains the origin with the server reason, once', async () => {
  const { warn } = spies();
  vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('/config') ? new Response(JSON.stringify(baseCfg())) : new Response(JSON.stringify({ message: 'Origin not allowed' }), { status: 403 }))));
  const sdk = await load();
  sdk.init('pk_x', { ...opts, debug: true });
  await tick(10);
  sdk.track('a'); sdk.track('b');
  await tick(6000);
  await until(() => warn.mock.calls.some((c) => /origin/i.test(String(c[0]))));
  const msgs = warn.mock.calls.map((c) => String(c[0])).filter((m) => /origin/i.test(m));
  expect(msgs).toHaveLength(1);
  expect(msgs[0]).toContain(location.origin);
  expect(msgs[0]).toContain('Server says: "Origin not allowed"');
  expect(msgs[0]).toContain('https://st.test/i/v1/doctor?key=pk_x');
});

it('debug: a 401 explains the key', async () => {
  const { warn } = spies();
  vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('/config') ? new Response('not json', { status: 401 }) : new Response('', { status: 401 }))));
  const sdk = await load();
  sdk.init('pk_x', { ...opts, debug: true });
  await tick(100);
  await until(() => warn.mock.calls.some((c) => /refused the public key/.test(String(c[0]))));
  expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => /refused the public key/.test(m))).toHaveLength(1);
});

it('debug: no published consent banner is mentioned once; a published one is not', async () => {
  const a = spies();
  mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk_x', { ...opts, debug: true });
  await tick(100);
  await until(() => a.info.mock.calls.some((c) => /No consent banner/.test(String(c[0]))));
  expect(a.info.mock.calls.map((c) => String(c[0])).filter((m) => /No consent banner/.test(m))).toHaveLength(1);
  a.info.mockClear();
  localStorage.clear();
  mockFetch(baseCfg({ consent: consentCfg() }));
  const sdk2 = await load();
  await fresh();
  sdk2.init('pk_x', { ...opts, debug: true });
  await tick(100);
  expect(a.info).not.toHaveBeenCalled();
});

it('without debug no message is ever logged, even on a refusal', async () => {
  const a = spies();
  vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('/config') ? new Response(JSON.stringify(baseCfg())) : new Response('{}', { status: 403 }))));
  const sdk = await load();
  sdk.init('pk_x', opts);
  await tick(10);
  sdk.track('a');
  await tick(6000);
  expect(a.warn).not.toHaveBeenCalled();
  expect(a.info).not.toHaveBeenCalled();
});
