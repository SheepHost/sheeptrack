import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restoreHistory, useTimers, baseCfg, consentCfg, load, mockFetch, tick, until } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const };
const KEY = 'pt_utm';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); sessionStorage.clear(); history.replaceState(null, '', '/'); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A visitor who already accepted analytics: the SDK starts in full mode, as on a second visit. */
const full = () => {
  const cfg = baseCfg({ consent: consentCfg() });
  localStorage.setItem('pt_consent', JSON.stringify({ c: { necessary: true, analytics: true }, id: 'c1', v: 1, t: Date.now() }));
  localStorage.setItem('pt_cfg', JSON.stringify(cfg));
  return cfg;
};
/** Starts a page load at `url` and returns the props of the first $pageview it sends. */
async function pageview(url: string, cfg = baseCfg()) {
  restoreHistory(); // the previous instance of the test must not see this navigation and answer in place of the new one
  history.replaceState(null, '', url);
  const be = mockFetch(cfg);
  const sdk = await load();
  sdk.init('pk', opts);
  await tick(5000);
  await until(() => be.events().length > 0);
  return { be, sdk, props: be.events().flatMap((c) => c.body.batch).find((e: any) => e.event === '$pageview')?.props };
}
const stored = () => JSON.parse(sessionStorage.getItem(KEY) || 'null');

describe('utm_* across page loads', () => {
  it('UTM-1: a later page load without utm still carries the campaign', async () => {
    const cfg = full();
    const first = await pageview('/landing?utm_source=reddit&utm_medium=social&utm_campaign=posts-groupes', cfg);
    expect(first.props).toMatchObject({ utm_source: 'reddit', utm_medium: 'social', utm_campaign: 'posts-groupes' });
    expect(stored().u).toEqual({ utm_source: 'reddit', utm_medium: 'social', utm_campaign: 'posts-groupes' });
    vi.clearAllTimers();
    const second = await pageview('/pricing', cfg);
    expect(second.props).toMatchObject({ utm_source: 'reddit', utm_medium: 'social', utm_campaign: 'posts-groupes' });
  });

  it('UTM-2: a new campaign replaces the old set instead of mixing with it', async () => {
    const cfg = full();
    await pageview('/a?utm_source=a&utm_term=old', cfg);
    vi.clearAllTimers();
    const next = await pageview('/b?utm_source=b', cfg);
    expect(next.props.utm_source).toBe('b');
    expect(next.props).not.toHaveProperty('utm_term');
    expect(stored().u).toEqual({ utm_source: 'b' });
  });

  it('UTM-3: nothing is written outside the full mode (no banner: in memory only)', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    const { props } = await pageview('/a?utm_source=nl');
    expect(props.utm_source).toBe('nl'); // the current page still counts
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(set.mock.calls.map((c) => c[0])).not.toContain(KEY);
  });

  it('UTM-3b: a refusal does not write it either', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ c: { necessary: true }, id: 'c1', v: 1, t: Date.now() }));
    localStorage.setItem('pt_cfg', JSON.stringify(baseCfg({ consent: consentCfg() })));
    history.replaceState(null, '', '/a?utm_source=nl');
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(6000); // a refusal sends nothing: there is no event to wait for
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('UTM-3c: written once consent is granted after the first pageview', async () => {
    history.replaceState(null, '', '/a?utm_source=nl');
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(sessionStorage.getItem(KEY)).toBeNull(); // before the choice
    sdk.optIn();
    await tick(10);
    expect(stored().u).toEqual({ utm_source: 'nl' });
  });

  it('UTM-4: withdrawing consent removes it', async () => {
    const cfg = full();
    const { sdk } = await pageview('/a?utm_source=nl', cfg);
    expect(stored()).not.toBeNull();
    sdk.optOut();
    await tick(10);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('UTM-5: corrupted or hostile storage is ignored', async () => {
    const cfg = full();
    for (const bad of ['{not json', 'null', '[]', '"x"', '{"u":"x","t":1}', '{"u":{"utm_source":5,"x":"y"},"t":' + Date.now() + '}', '{"u":{"utm_source":"ok"}}']) {
      sessionStorage.setItem(KEY, bad);
      vi.clearAllTimers();
      const { props } = await pageview('/p', cfg);
      expect(props, bad).not.toHaveProperty('utm_source');
      expect(props, bad).not.toHaveProperty('x');
    }
  });

  it('UTM-5b: blocked sessionStorage never throws and the current page still counts', async () => {
    const cfg = full();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string) { if (this === sessionStorage) throw new Error('quota'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) { if (this === sessionStorage) throw new Error('blocked'); return null; });
    const { props } = await pageview('/a?utm_source=nl', cfg);
    expect(props.utm_source).toBe('nl');
  });

  it('UTM-6: a set older than the session length is ignored; a fresh one is kept', async () => {
    const cfg = full();
    sessionStorage.setItem(KEY, JSON.stringify({ u: { utm_source: 'old' }, t: Date.now() - 30 * 60e3 }));
    expect((await pageview('/p', cfg)).props).not.toHaveProperty('utm_source');
    vi.clearAllTimers();
    sessionStorage.setItem(KEY, JSON.stringify({ u: { utm_source: 'fresh' }, t: Date.now() - 30 * 60e3 + 5000 }));
    expect((await pageview('/p', cfg)).props.utm_source).toBe('fresh');
  });

  it('UTM-7: values are cut to 200 characters, in the URL and in storage', async () => {
    const cfg = full();
    const long = 'x'.repeat(250);
    expect((await pageview('/a?utm_source=' + long, cfg)).props.utm_source).toHaveLength(200);
    vi.clearAllTimers();
    sessionStorage.setItem(KEY, JSON.stringify({ u: { utm_source: long }, t: Date.now() }));
    expect((await pageview('/p', cfg)).props.utm_source).toHaveLength(200);
  });

  it('a stored set is not read outside full mode, and is removed', async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ u: { utm_source: 'old' }, t: Date.now() }));
    const { props } = await pageview('/p'); // no banner: in-memory measurement
    expect(props).not.toHaveProperty('utm_source');
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a stored time in the future is ignored', async () => {
    const cfg = full();
    sessionStorage.setItem(KEY, JSON.stringify({ u: { utm_source: 'old' }, t: 1e15 }));
    expect((await pageview('/p', cfg)).props).not.toHaveProperty('utm_source');
  });

  it('keeps at most 10 utm_* and ignores empty values; an empty one does not erase the set', async () => {
    const cfg = full();
    const many = Array.from({ length: 30 }, (_, i) => `utm_k${i}=v`).join('&');
    const { props } = await pageview('/a?' + many, cfg);
    expect(Object.keys(props).filter((k) => k.startsWith('utm_'))).toHaveLength(10);
    vi.clearAllTimers();
    await pageview('/b?utm_source=nl', cfg);
    vi.clearAllTimers();
    expect((await pageview('/c?utm_source=&utm_medium=', cfg)).props.utm_source).toBe('nl');
  });

  it('withdrawal empties the campaign: later navigation and a later opt-in do not bring it back', async () => {
    const cfg = full();
    const { sdk, be } = await pageview('/a?utm_source=nl', cfg);
    sdk.optOut();
    await tick(10);
    be.calls.length = 0;
    history.pushState(null, '', '/b');
    await tick(10);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    sdk.optIn();
    await tick(10);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a page left open for more than a session starts without the old campaign', async () => {
    const cfg = full();
    const { sdk, be } = await pageview('/a?utm_source=nl', cfg);
    await tick(31 * 60e3);
    be.calls.length = 0;
    history.pushState(null, '', '/b');
    await tick(5000);
    await until(() => be.events().length > 0);
    const evs = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$pageview');
    expect(evs.at(-1).props).not.toHaveProperty('utm_source');
    void sdk;
  });

  it('a page without utm does not erase the stored set', async () => {
    const cfg = full();
    await pageview('/a?utm_source=nl', cfg);
    vi.clearAllTimers();
    await pageview('/b', cfg);
    expect(stored().u).toEqual({ utm_source: 'nl' });
  });
});
