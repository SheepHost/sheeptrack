import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useTimers, baseCfg, cfgCache, consentCfg, load, mockFetch, tick } from './helpers.js';

beforeEach(() => { useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const v = JSON.parse(readFileSync(resolve(process.cwd(), '../protocol/test-vectors/flags.json'), 'utf8'));

it('matches packages/protocol/test-vectors/flags.json through the public API', async () => {
  mockFetch(baseCfg(), { flags: v.flags });
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', batchSize: 1e9, batchInterval: 1e9, pageviews: false, autocapture: false, errors: false, network: false, vitals: false, console: false });
  sdk.optIn(); // personalization lets identify() pin the distinct_id of each vector
  await tick(10);
  sdk.flags.isEnabled(v.flags[0].key);
  await tick(10);
  for (const c of v.cases) {
    sdk.reset();
    // An empty id is protocol-level vector data: the SDK refuses identify('') (see robust.test.ts), so there is nothing to evaluate through it.
    if (!c.distinct_id) continue;
    sdk.identify(c.distinct_id, v.propsets[c.props]);
    expect({ enabled: sdk.flags.isEnabled(c.flag), variant: sdk.flags.getVariant(c.flag), payload: sdk.flags.getPayload(c.flag) })
      .toEqual({ enabled: c.result.enabled, variant: c.result.variant, payload: c.result.payload });
  }
}, 30_000); // loops over every protocol vector: the default 5 s is too tight on a busy CI runner

it('emits $feature_flag_called once per flag and notifies onChange on reload', async () => {
  const be = mockFetch(baseCfg(), { flags: v.flags });
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, autocapture: false, errors: false, network: false, vitals: false, console: false });
  await tick(10);
  const cb = vi.fn();
  sdk.flags.onChange(cb);
  await tick(10);
  sdk.flags.isEnabled('pricing-test'); sdk.flags.isEnabled('pricing-test');
  await tick(6000);
  expect(be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$feature_flag_called')).toHaveLength(1);
  const n = cb.mock.calls.length;
  await sdk.flags.reload();
  expect(cb.mock.calls.length).toBe(n + 1);
});

it('reads the pt_flags cache before the network answers when the stored choice allows it', async () => {
  const cfg = baseCfg({ consent: consentCfg() });
  localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
  localStorage.setItem('pt_cfg', cfgCache(cfg));
  localStorage.setItem('pt_flags', JSON.stringify([{ key: 'cached', active: true, rollout_percent: 100, groups: [] }]));
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))); // offline: nothing ever answers
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, autocapture: false, errors: false, network: false, vitals: false, console: false });
  expect(sdk.flags.isEnabled('cached')).toBe(true);
});
