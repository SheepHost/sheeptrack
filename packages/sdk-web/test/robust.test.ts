// The SDK runs inside customers' sites: whatever it is given (hostile props, corrupted storage, a broken environment), it must never throw into the host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseCfg, cfgCache, consentCfg, load, mockFetch, restoreHistory, tick, until, useTimers } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); document.body.innerHTML = ''; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const names = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch).map((e: any) => e.event);

describe('properties that cannot be serialised', () => {
  it('a circular or BigInt prop drops that event only: the queue is not blocked, the next events go out', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const loop: any = {}; loop.self = loop;
    expect(() => sdk.track('circular', loop)).not.toThrow();
    expect(() => sdk.track('bigint', { n: 10n })).not.toThrow();
    expect(() => sdk.track('toJSON', { toJSON() { throw new Error('boom'); } })).not.toThrow();
    sdk.track('good');
    await tick(5000);
    await until(() => be.events().length > 0);
    expect(names(be)).toEqual(['good']);
    sdk.track('after');
    await tick(5000);
    await until(() => be.events().length > 1);
    expect(names(be)).toEqual(['good', 'after']);
  });

  it('the page-hide beacon is still sent after a bad prop (it used to throw before sendBeacon)', async () => {
    mockFetch(baseCfg());
    const beacon = vi.fn(() => true);
    vi.stubGlobal('navigator', Object.create(navigator, { sendBeacon: { value: beacon } }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const loop: any = {}; loop.self = loop;
    sdk.track('circular', loop);
    sdk.track('good');
    expect(() => dispatchEvent(new Event('pagehide'))).not.toThrow();
    expect(beacon).toHaveBeenCalledTimes(1);
  });

  it('identify with unserialisable traits does not throw and does not poison later events or flag evaluation', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn();
    await tick(10);
    expect(() => sdk.identify('u1', { n: 10n })).not.toThrow();
    sdk.track('after');
    await tick(5000);
    await until(() => names(be).includes('after'));
    expect(names(be)).toContain('after');
  });

  it('a value that is not valid JSON-clonable is detached from the host object: a later mutation does not change the event', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const p = { nested: { plan: 'free' } };
    sdk.track('x', p);
    p.nested.plan = 'mutated';
    await tick(5000);
    await until(() => be.events().length > 0);
    expect(be.events()[0].body.batch[0].props.nested.plan).toBe('free');
  });
});

describe('pack', () => {
  it('a failing gzip falls back to a plain-text Blob instead of throwing', async () => {
    vi.stubGlobal('CompressionStream', class { constructor() { throw new Error('no gzip'); } });
    const { pack } = await import('../src/util.js');
    const b = await pack('{"a":1}');
    expect(await b.text()).toBe('{"a":1}');
    expect(b.type).toBe('text/plain');
  });

  it('events still reach the server when gzip fails', async () => {
    vi.stubGlobal('CompressionStream', class { constructor() { throw new Error('no gzip'); } });
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(5000);
    await until(() => be.events().length > 0);
    expect(names(be)).toEqual(['x']);
  });
});

describe('wrappers installed on the host page', () => {
  it('a throwing navigation hook never blocks history.pushState', async () => {
    mockFetch(baseCfg());
    vi.stubGlobal('cancelAnimationFrame', () => { throw new Error('hook'); }); // the scroll hook calls it first
    const sdk = await load();
    sdk.init('pk', { ...opts, autocapture: true, pageviews: true });
    await tick(10);
    expect(() => history.pushState(null, '', '/next')).not.toThrow();
    expect(location.pathname).toBe('/next');
    history.pushState(null, '', '/');
  });

  it('console.* still calls the original and never throws, even when the message cannot be built', async () => {
    mockFetch(baseCfg());
    const orig = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sdk = await load();
    sdk.init('pk', { ...opts, console: ['error'] });
    await tick(10);
    const hostile = { toJSON() { throw new Error('a'); }, toString() { throw new Error('b'); } };
    expect(() => console.error('x', hostile)).not.toThrow();
    expect(orig).toHaveBeenCalledTimes(1);
  });

  it('fetch: the host gets its own response and its own rejection, whatever the SDK does with them', async () => {
    mockFetch(baseCfg());
    const res: any = { status: 200, headers: { get() { throw new Error('headers'); } } };
    const host = vi.fn(async (u: string) => (String(u).includes('/i/v1/') ? new Response('{}') : res));
    vi.stubGlobal('fetch', host);
    const sdk = await load();
    sdk.init('pk', { ...opts, network: true });
    await tick(10);
    await expect(fetch('https://api.test/x')).resolves.toBe(res); // the SDK failed to read the headers: not the host's problem
    host.mockRejectedValueOnce(new TypeError('offline'));
    await expect(fetch('https://api.test/y')).rejects.toThrow('offline');
    await expect(fetch(undefined as any)).resolves.toBe(res); // odd input is passed on untouched
  });

  it('an unhandled rejection with a reason that cannot be stringified does not make the SDK throw', async () => {
    mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, errors: true });
    await tick(10);
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push(e);
    addEventListener('error', on);
    const ev = new Event('unhandledrejection');
    Object.defineProperty(ev, 'reason', { value: Object.create(null) });
    dispatchEvent(ev);
    removeEventListener('error', on);
    expect(seen).toEqual([]);
  });

  it('a feature-flag subscriber that throws does not stop the others nor reject the reload', async () => {
    mockFetch(baseCfg(), { flags: [] });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const ok = vi.fn();
    sdk.flags.onChange(() => { throw new Error('subscriber'); });
    sdk.flags.onChange(ok);
    await expect(Promise.resolve(sdk.flags.reload())).resolves.toBeUndefined();
    await tick(10);
    expect(ok).toHaveBeenCalled();
  });
});

describe('corrupted storage and bad input', () => {
  it('pt_consent without its choices object does not break init and counts as no choice', async () => {
    for (const bad of ['{"id":"x","v":1,"t":1}', '{"c":null}', '[]', '5', '"s"', '{"id":"x","v":1,"t":1,"c":[1]}']) {
      localStorage.setItem('pt_consent', bad);
      mockFetch(baseCfg({ consent: consentCfg() }));
      const sdk = await load();
      expect(() => sdk.init('pk', opts), bad).not.toThrow();
      await tick(10);
      expect(sdk.consent.get(), bad).toBeNull();
      expect(() => sdk.track('x'), bad).not.toThrow();
    }
  });

  it('pt_q with null / non-object entries does not break the adoption of a valid consent, and the good events are kept', async () => {
    const good = { id: 'e1', event: 'old', ts: new Date().toISOString(), distinct_id: 'anon_old', session_id: 's', props: {} };
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    localStorage.setItem('pt_q', JSON.stringify([null, 5, 'x', {}, { event: 'no-id' }, good]));
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    expect(() => sdk.init('pk', opts)).not.toThrow();
    await tick(6000);
    await until(() => be.events().length > 0);
    expect(names(be)).toEqual(['old']);
  });

  it('pt_u, pt_s and pt_cfg of the wrong shape are ignored', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true, personalization: true } }));
    localStorage.setItem('pt_u', '{"u":5,"tr":"x"}'); localStorage.setItem('pt_s', JSON.stringify({ t: Date.now() })); localStorage.setItem('pt_cfg', '[1]');
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    expect(() => sdk.init('pk', opts)).not.toThrow();
    await tick(10);
    sdk.track('x');
    await tick(5000);
    await until(() => be.events().length > 0);
    const e = be.events()[0].body.batch[0];
    expect(typeof e.session_id).toBe('string');
    expect(e.distinct_id).toMatch(/^anon_/);
    expect(e.identified).toBeUndefined();
  });

  it('pt_flags / flag definitions that are not arrays (or hold null entries) do not throw', async () => {
    for (const cached of ['{"a":1}', '5', 'null', '[null, 3, {"key":"k","enabled":true}]']) {
      localStorage.clear();
      localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
      localStorage.setItem('pt_flags', cached);
      localStorage.setItem('pt_cfg', cfgCache(baseCfg({ consent: consentCfg() }))); // cached config: the flag cache is readable at init
      mockFetch(baseCfg({ consent: consentCfg() }), { flags: { not: 'an array' } as any });
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      expect(() => sdk.flags.isEnabled('k'), cached).not.toThrow();
      await tick(50);
    }
  });

  it('init without host, without key or with garbage options is refused cleanly and leaves the SDK usable by a correct init', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    for (const bad of [undefined, null, {}, { host: '' }, { host: '  ' }, { host: 5 }] as any[]) expect(() => sdk.init('pk', bad), String(bad)).not.toThrow();
    expect(() => sdk.init('', { host: 'https://st.test' })).not.toThrow();
    expect(() => sdk.track('x')).not.toThrow();
    expect(() => sdk.identify('u')).not.toThrow();
    expect(be.calls).toHaveLength(0); // nothing was half-installed
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('ok');
    await tick(5000);
    await until(() => be.events().length > 0);
    expect(names(be)).toEqual(['ok']);
  });

  it('optOut() called before init() is not dropped: it is applied as soon as the SDK starts (a refusal is never lost)', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    expect(() => sdk.optOut()).not.toThrow();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(6000);
    expect(be.events()).toHaveLength(0);
    expect(sdk.consent.get()).toEqual({ necessary: true });
  });

  it('the <script> snippet: no data-host and an empty src does not throw, and does not init half-way', async () => {
    mockFetch(baseCfg());
    vi.resetModules();
    Object.defineProperty(document, 'currentScript', { value: { dataset: { key: 'pk' }, src: '' }, configurable: true });
    try {
      await expect(import('../src/iife.js')).resolves.toBeDefined();
      expect((globalThis as any).SheepTrack).toBeDefined();
    } finally { delete (document as any).currentScript; }
  });

  it('public API calls never throw, even when the internals do (storage that throws on every access)', async () => {
    mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    for (const f of [() => sdk.track('x'), () => sdk.identify('u'), () => sdk.reset(), () => sdk.optIn(), () => sdk.optOut(), () => sdk.consent.get(), () => sdk.replay.pause(), () => sdk.replay.resume(), () => sdk.flags.isEnabled('k')]) expect(f).not.toThrow();
    await tick(6000);
  });
});

describe('what init and identify still accept', () => {
  it('a relative host (same-origin proxy) is a host; a numeric user id is an id', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, host: '/st/' });
    sdk.optIn();
    await tick(10);
    sdk.identify(42 as any, { a: 1 });
    sdk.identify(NaN as any);
    await tick(6000);
    await until(() => be.events().length > 0);
    expect(be.events()[0].url).toBe('/st/i/v1/events');
    expect(be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$identify').map((e: any) => e.distinct_id)).toEqual(['42']);
  });
});
