// @vitest-environment jsdom
// Consent withdrawal must be immediate and complete: persisted before the config is known, followed by the other tabs, honoured by retries,
// and it must reach what is already queued. Each test seeds the storage a previous page would have left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseCfg, cfgCache, consentCfg, isolateListeners, lazyLoad, load, mockFetch, tick, until, useTimers } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
isolateListeners();
beforeEach(() => { useTimers(); localStorage.clear(); document.body.innerHTML = ''; });
afterEach(() => { delete (navigator as any).sendBeacon; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const cfg = (over: object = {}) => baseCfg({ consent: consentCfg(over) });
const granted = { necessary: true, analytics: true, replay: false, personalization: false };
/** What a previous visit left: a consent (valid for the policy version 1), its id, session and queue. */
function seed(c: Record<string, boolean> = granted, extra: { t?: number; v?: number; cached?: boolean } = {}) {
  localStorage.setItem('pt_consent', JSON.stringify({ id: 'c1', v: extra.v ?? 1, t: extra.t ?? Date.now(), c }));
  if (extra.cached !== false) localStorage.setItem('pt_cfg', cfgCache(cfg()));
  localStorage.setItem('pt_id', JSON.stringify('anon_stored'));
  localStorage.setItem('pt_s', JSON.stringify({ id: 'S', t: Date.now(), u: 0, v: 0, n: 0 }));
  localStorage.setItem('pt_q', JSON.stringify([{ id: 'q1', event: 'queued', ts: new Date().toISOString(), distinct_id: 'anon_stored', session_id: 'S', props: {} }]));
  localStorage.setItem('pt_u', JSON.stringify({ u: 'user1', tr: { plan: 'pro' } }));
}
const stored = () => Object.fromEntries(['pt_id', 'pt_s', 'pt_q', 'pt_u', 'pt_consent'].map((k) => [k, localStorage.getItem(k)]));
const sentNames = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch).map((e: any) => e.event);

describe('refusal before the config is known', () => {
  it('optOut() is persisted at once: a reload cannot find the old "analytics: true" and resume tracking', async () => {
    seed(granted, { cached: false });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); })); // the config never arrives
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optOut();
    const c = JSON.parse(localStorage.getItem('pt_consent')!);
    expect(c.c.analytics).toBeFalsy();
    expect(c.p).toBe('withdraw'); // the proof is still to be sent
    expect(stored().pt_id).toBeNull(); expect(stored().pt_q).toBeNull(); expect(stored().pt_u).toBeNull();
    // reload, the network is back (the first page is gone: its retry timers with it)
    vi.clearAllTimers();
    vi.unstubAllGlobals();
    const be = mockFetch(cfg());
    const again = await load();
    again.init('pk', opts);
    await tick(10);
    again.track('x');
    await tick(6000);
    expect(be.events()).toHaveLength(0);
    expect(stored().pt_id).toBeNull();
    expect(stored().pt_q).toBeNull();
    const proofs = be.calls.filter((x) => x.url.endsWith('/i/v1/consent'));
    expect(proofs).toHaveLength(1);
    expect(proofs[0].body.source).toBe('withdraw');
    expect(proofs[0].body.choices.analytics).toBeFalsy();
  });

  it('optOut() with no earlier choice and no config writes the refusal at once (the exempt measurement must not start on a reload), and sends its receipt once the config is there', async () => {
    const be = mockFetch(cfg());
    let up = false;
    const real = fetch;
    vi.stubGlobal('fetch', (...a: Parameters<typeof fetch>) => (up ? real(...a) : Promise.reject(new TypeError('offline'))));
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optOut();
    expect(JSON.parse(localStorage.getItem('pt_consent')!)).toMatchObject({ v: 0, c: { necessary: true }, x: 1 });
    expect(be.calls.filter((x) => x.url.endsWith('/i/v1/consent'))).toHaveLength(0); // no policy version yet: no receipt
    up = true;
    await tick(90_000); // the config is retried
    await until(() => be.calls.some((x) => x.url.endsWith('/i/v1/consent')));
    expect(be.calls.filter((x) => x.url.endsWith('/i/v1/consent'))).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('pt_consent')!).c.analytics).toBeFalsy();
  });
});

describe('several tabs', () => {
  it('a withdrawal made in another tab stops this tab: queue emptied, nothing sent, pt_id / pt_s / pt_q not recreated, no second proof', async () => {
    seed(granted);
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('before');
    // tab B refuses: it writes the choice, wipes the identifiers
    const refused = JSON.stringify({ id: 'c1', v: 1, t: Date.now(), c: { necessary: true }, p: 'withdraw' });
    for (const k of ['pt_id', 'pt_s', 'pt_q', 'pt_u']) localStorage.removeItem(k);
    localStorage.setItem('pt_consent', refused);
    dispatchEvent(new StorageEvent('storage', { key: 'pt_consent', newValue: refused, storageArea: localStorage }));
    expect(sdk.consent.get()).toEqual({ necessary: true });
    sdk.track('after');
    await tick(10_000);
    expect(be.events()).toHaveLength(0);
    for (const k of ['pt_id', 'pt_s', 'pt_q', 'pt_u']) expect(localStorage.getItem(k), k).toBeNull();
    expect(localStorage.getItem('pt_consent')).toBe(refused); // this tab never rewrites the choice of the other
    expect(be.calls.filter((x) => x.url.endsWith('/i/v1/consent'))).toHaveLength(0); // and does not send its proof again
  });

  it('a grant made in another tab is followed: a tab that was waiting for a choice starts sending', async () => {
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('waiting');
    const choice = JSON.stringify({ id: 'c2', v: 1, t: Date.now(), c: { necessary: true, analytics: true } });
    localStorage.setItem('pt_consent', choice);
    dispatchEvent(new StorageEvent('storage', { key: 'pt_consent', newValue: choice, storageArea: localStorage }));
    expect(sdk.consent.get()).toEqual({ necessary: true, analytics: true });
    await tick(6000);
    await until(() => be.events().length > 0);
    expect(sentNames(be)).toEqual(['waiting']);
  });

  it('an unrelated storage key, or a pt_consent that no longer parses, changes nothing / counts as no choice', async () => {
    seed(granted);
    mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    dispatchEvent(new StorageEvent('storage', { key: 'other', newValue: 'x', storageArea: localStorage }));
    expect(sdk.consent.get()).toEqual(granted);
    localStorage.setItem('pt_consent', '{broken');
    dispatchEvent(new StorageEvent('storage', { key: 'pt_consent', newValue: '{broken', storageArea: localStorage }));
    expect(sdk.consent.get()).toBeNull();
    localStorage.clear();
    expect(() => dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }))).not.toThrow(); // localStorage.clear() in another tab
  });

  it('pt_q is merged by event id: what another tab queued is kept, what this tab sent does not come back', async () => {
    seed(granted);
    localStorage.removeItem('pt_q');
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('a');
    await tick(1100); // saved
    const mine = JSON.parse(localStorage.getItem('pt_q')!);
    expect(mine.map((e: any) => e.event)).toEqual(['a']);
    const other = { id: 'x2', event: 'from-tab-B', ts: new Date().toISOString(), distinct_id: 'anon_stored', session_id: 'S', props: {} };
    localStorage.setItem('pt_q', JSON.stringify([...mine, other])); // tab B saved its queue on top of ours
    sdk.track('b');
    await tick(1100);
    expect(JSON.parse(localStorage.getItem('pt_q')!).map((e: any) => e.event).sort()).toEqual(['a', 'b', 'from-tab-B']); // not overwritten
    await tick(6000); // this tab sends a and b
    await until(() => sentNames(be).length >= 2);
    expect(sentNames(be)).toEqual(['a', 'b']);
    const left = JSON.parse(localStorage.getItem('pt_q')!);
    expect(left.map((e: any) => e.event)).toEqual(['from-tab-B']); // a and b are gone, tab B's event waits for its own tab
  });
});

describe('withdrawal while something is in flight', () => {
  it('a batch retried forever after a 5xx stops being retried when consent is withdrawn', async () => {
    seed(granted);
    localStorage.removeItem('pt_q');
    const be = mockFetch(cfg(), { status: () => 503 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(5000);
    expect(be.events().length).toBeGreaterThanOrEqual(1);
    sdk.optOut();
    const n = be.events().length;
    await tick(10 * 60_000); // ten minutes of backoff
    expect(be.events()).toHaveLength(n); // not one more attempt carrying the visitor's events
  });

  it('replay does not start with analytics refused (only "replay" granted), and stops when the choice leaves full measurement', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn(['replay']);
    for (let i = 0; i < 12; i++) await tick(1000);
    document.body.insertAdjacentHTML('beforeend', '<p>x</p>');
    await tick(6000);
    expect(be.calls.filter((c) => c.url.includes('/replay/'))).toHaveLength(0);

    sdk.optIn(); // everything: replay starts
    for (let i = 0; i < 40 && !be.calls.some((c) => c.url.includes('/replay/')); i++) await tick(1000);
    expect(be.calls.some((c) => c.url.includes('/replay/'))).toBe(true);
    sdk.optIn(['replay']); // analytics withdrawn, replay still "granted": the recorder must stop with the measurement
    await tick(100);
    const n = be.calls.filter((c) => c.url.includes('/replay/')).length;
    document.body.insertAdjacentHTML('beforeend', '<p>y</p>');
    await tick(10_000);
    expect(be.calls.filter((c) => c.url.includes('/replay/'))).toHaveLength(n);
  });
});

describe('what is already queued when personalization is withdrawn', () => {
  it('queued events lose the user id, the identified flag and the $identify (with its traits)', async () => {
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    sdk.identify('user1', { plan: 'pro', email: 'a@b.fr' });
    sdk.track('as-user');
    sdk.optIn(['analytics']); // personalization withdrawn before the batch leaves
    sdk.track('anonymous');
    await tick(6000);
    await until(() => be.events().length > 0);
    const evs = be.events().flatMap((c) => c.body.batch);
    expect(evs.map((e: any) => e.event)).toEqual(['as-user', 'anonymous']); // $identify dropped
    for (const e of evs) { expect(e.distinct_id).toMatch(/^anon_/); expect(e.identified).toBeUndefined(); }
    expect(JSON.stringify(evs)).not.toMatch(/user1|a@b\.fr|"plan"/);
    expect(localStorage.getItem('pt_u')).toBeNull();
    expect(localStorage.getItem('pt_q') ?? '').not.toMatch(/user1|a@b\.fr/);
  });

  it('the same cleaning applies to the copy kept in pt_q', async () => {
    mockFetch(cfg(), { status: () => 503 });
    const sdk = await load();
    sdk.init('pk', { ...opts, batchInterval: 1e9, batchSize: 1e9 });
    await tick(10);
    sdk.optIn();
    sdk.identify('user1', { plan: 'pro' });
    sdk.track('as-user');
    await tick(1100);
    expect(localStorage.getItem('pt_q')).toContain('user1'); // saved while identified
    sdk.optIn(['analytics']);
    await tick(10);
    expect(localStorage.getItem('pt_q') ?? '').not.toContain('user1');
    expect(localStorage.getItem('pt_q') ?? '').toContain('as-user');
  });
});

describe('a stored choice that does not hold any more', () => {
  it('expired: the persistent identifiers, session, user and queue are removed (the refusal record itself stays)', async () => {
    seed(granted, { t: Date.now() - 200 * 864e5 });
    mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(sdk.consent.get()).toBeNull();
    for (const k of ['pt_id', 'pt_s', 'pt_q', 'pt_u']) expect(localStorage.getItem(k), k).toBeNull();
    expect(localStorage.getItem('pt_consent')).not.toBeNull();
  });

  it('policy version changed: same cleaning, once the fresh config shows the new version', async () => {
    seed(granted, { cached: false });
    mockFetch(baseCfg({ consent: consentCfg({ version: 2 }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(sdk.consent.get()).toBeNull();
    for (const k of ['pt_id', 'pt_s', 'pt_q', 'pt_u']) expect(localStorage.getItem(k), k).toBeNull();
  });

  it('a page that waits for a first choice keeps its buffered events (nothing stored, nothing to forget)', async () => {
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('buffered');
    await tick(10);
    sdk.optIn();
    await tick(6000);
    await until(() => be.events().length > 0);
    expect(sentNames(be)).toEqual(['buffered']);
  });
});

describe('events buffered before the choice', () => {
  it('take the session of the stored one when it is adopted: one session id for the whole page', async () => {
    localStorage.setItem('pt_s', JSON.stringify({ id: 'S', t: Date.now(), u: 0, v: 0, n: 0 }));
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('before');
    sdk.optIn();
    sdk.track('after');
    await tick(6000);
    await until(() => sentNames(be).length >= 2);
    const evs = be.events().flatMap((c) => c.body.batch);
    expect(evs.map((e: any) => e.session_id)).toEqual(['S', 'S']);
  });
});

describe('the consent proof', () => {
  it('a page hide while the proof is not acknowledged keeps the events (queued, saved) instead of beaconing them ahead of it', async () => {
    mockFetch(cfg(), { consentStatus: () => 503 });
    const beacon = vi.fn((..._a: unknown[]) => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    sdk.track('x');
    await tick(100);
    dispatchEvent(new Event('pagehide'));
    expect(beacon).not.toHaveBeenCalled();
    expect(localStorage.getItem('pt_q')).toContain('"x"');
  });

  it('once acknowledged, a page hide beacons the events as before', async () => {
    mockFetch(cfg());
    const beacon = vi.fn((..._a: unknown[]) => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await tick(500);
    await until(() => !JSON.parse(localStorage.getItem('pt_consent')!).p);
    sdk.track('x');
    dispatchEvent(new Event('pagehide'));
    expect(beacon.mock.calls.filter((c: any[]) => String(c[0]).endsWith('/i/v1/events'))).toHaveLength(1);
  });

  it('a permanent 4xx on the proof is final: it is not sent again on every later page load', async () => {
    const be = mockFetch(cfg(), { consentStatus: () => 400 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await tick(500);
    await until(() => be.calls.some((c) => c.url.endsWith('/i/v1/consent')));
    await tick(500);
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBeUndefined();
    const sent = () => be.calls.filter((c) => c.url.endsWith('/i/v1/consent')).length;
    const n = sent();
    const again = await load();
    again.init('pk', opts);
    await tick(2000);
    expect(sent()).toBe(n);
  });

  it('a 5xx on the proof stays pending (retried on the next page load)', async () => {
    const be = mockFetch(cfg(), { consentStatus: () => 503 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await tick(120_000);
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBe('api');
    expect(be.calls.filter((c) => c.url.endsWith('/i/v1/consent')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('identity that must not survive', () => {
  const identified = (id: string, ev = 'from-tab-B') => ({ id, event: ev, ts: new Date().toISOString(), distinct_id: 'user1', identified: true, session_id: 'S', props: {} });
  const idEvent = { ...identified('x3', '$identify'), anonymous_id: 'anon_stored', traits: { email: 'a@b.fr' } };

  it('withdrawing personalization also cleans the events another tab left in pt_q', async () => {
    seed({ ...granted, personalization: true });
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    localStorage.setItem('pt_q', JSON.stringify([identified('x2'), idEvent])); // saved by tab B after this page adopted the queue
    sdk.optIn(['analytics']); // personalization withdrawn here
    sdk.track('mine');
    await tick(1100);
    const left = JSON.parse(localStorage.getItem('pt_q')!);
    expect(JSON.stringify(left)).not.toMatch(/user1|a@b\.fr/);
    expect(left.map((e: any) => e.event).sort()).toEqual(['from-tab-B', 'mine', 'queued']);
    await tick(6000);
    await until(() => be.events().length > 0);
    expect(JSON.stringify(be.events().map((c) => c.body.batch))).not.toMatch(/user1|a@b\.fr/);
  });

  it('a queue saved with identified events is anonymised when the page adopts it without personalization', async () => {
    seed(granted);
    localStorage.setItem('pt_q', JSON.stringify([identified('x2'), idEvent]));
    const be = mockFetch(cfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(6000);
    await until(() => be.events().length > 0);
    const evs = be.events().flatMap((c) => c.body.batch);
    expect(evs.map((e: any) => e.event)).toEqual(['from-tab-B']);
    expect(JSON.stringify(evs)).not.toMatch(/user1|a@b\.fr/);
  });

  it('a choice found outdated by the fresh config also drops the identity already loaded in memory (the exempt measurement must not send it)', async () => {
    seed({ ...granted, personalization: true }); // cached config of policy v1: the stored choice is trusted at first
    const be = mockFetch(baseCfg({ consent: consentCfg({ version: 2, exempt_analytics: true }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.track('before-config'); // identified as user1: the persistent state was adopted
    await tick(10_000);
    const sent = JSON.stringify(be.events().map((c) => c.body.batch));
    expect(sent).not.toMatch(/user1|anon_stored|before-config/);
    expect(localStorage.getItem('pt_id')).toBeNull();
    expect(localStorage.getItem('pt_u')).toBeNull();
  });
});

describe('replay chunks being retried', () => {
  it('a chunk retried after a 5xx stops being retried when consent is withdrawn', async () => {
    vi.stubGlobal('CompressionStream', undefined);
    const be = mockFetch(cfg());
    const inner = fetch;
    let replayCalls = 0;
    vi.stubGlobal('fetch', (u: any, i: any) => (String(u).includes('/replay/') ? (replayCalls++, Promise.resolve(new Response('', { status: 503 }))) : inner(u, i)));
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn();
    for (let i = 0; i < 40 && !replayCalls; i++) await tick(1000);
    document.body.insertAdjacentHTML('beforeend', '<p>x</p>');
    await tick(6000);
    expect(replayCalls).toBeGreaterThan(0);
    sdk.optOut();
    const n = replayCalls;
    await tick(15 * 60_000);
    expect(replayCalls).toBe(n);
    expect(be.calls.length).toBeGreaterThan(0);
  });
});

describe('the exempt measurement at page hide', () => {
  it('is sent even while the proof of a refusal is not acknowledged: nothing is saved for it, and it does not rely on the proof', async () => {
    mockFetch(cfg({ exempt_analytics: true }), { consentStatus: () => 503 });
    const beacon = vi.fn((..._a: unknown[]) => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn([]); // a refusal
    sdk.track('$pageview'); // the strict measurement sends page views, clicks and scroll depth only
    await lazyLoad(); // strict.js, which narrows what is sent
    dispatchEvent(new Event('pagehide'));
    expect(beacon.mock.calls.filter((c: any[]) => String(c[0]).endsWith('/i/v1/events'))).toHaveLength(1);
    expect(localStorage.getItem('pt_q')).toBeNull();
  });
});
