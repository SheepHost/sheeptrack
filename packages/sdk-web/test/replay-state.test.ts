// @vitest-environment jsdom
// `$replay`: the SDK says on its page views (and on the next event after a change) whether it records, and why not.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseCfg, consentCfg, isolateListeners, load, mockFetch, restoreHistory, tick, until, useTimers } from './helpers.js';

const record = vi.hoisted(() => Object.assign(vi.fn(), { takeFullSnapshot: vi.fn(), addCustomEvent: vi.fn() }));
vi.mock('rrweb', () => ({ record }));

isolateListeners();
beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); sessionStorage.clear(); record.mockReset(); record.mockReturnValue(() => {}); vi.stubGlobal('CompressionStream', undefined); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const };
type Be = ReturnType<typeof mockFetch>;
const sent = (be: Be) => be.events().flatMap((c) => c.body?.batch ?? []) as { event: string; props: Record<string, unknown> }[];
const states = (be: Be, name = '$pageview') => sent(be).filter((e) => e.event === name).map((e) => e.props.$replay);
const flushAll = async () => { for (let i = 0; i < 3; i++) await tick(6000); };
/** Lets the recorder cut and post its first chunk (refused with 403 by the backend), and checks it did. */
async function chunkRefused(be: Be) {
  const posted = () => be.calls.some((c) => c.url.includes('/i/v1/replay/'));
  for (let i = 0; i < 4 && !posted(); i++) await tick(5000);
  expect(posted()).toBe(true);
}
/** A banner is published and the visitor accepts everything once the config is there: the first page view waits for that choice. */
async function accepted(cfg = baseCfg(), init: object = {}) {
  const be = mockFetch({ ...cfg, consent: consentCfg() });
  const sdk = await load();
  sdk.init('pk', { ...opts, ...init });
  await tick(10);
  sdk.optIn();
  return { be, sdk };
}

describe('$replay on page views', () => {
  it('no banner published: no_banner (cookieless measurement never records)', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await flushAll();
    expect(states(be)).toEqual(['no_banner']);
    expect(record).not.toHaveBeenCalled();
  });

  it('banner published for the EU only, visitor elsewhere: out_of_region (not "no banner published"); in the EU, the visitor is asked', async () => {
    const real = Intl.DateTimeFormat;
    for (const [tz, want] of [['Asia/Tokyo', 'out_of_region'], ['Europe/Paris', 'no_consent']]) {
      vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...a: any[]) => Object.assign(new real(...a), { resolvedOptions: () => ({ timeZone: tz }) })) as any);
      try {
        const be = mockFetch(baseCfg({ consent: consentCfg({ regions: 'eu', exempt_analytics: true }) }));
        const sdk = await load();
        sdk.init('pk', opts);
        await flushAll();
        expect(states(be), tz).toEqual([want]);
      } finally { vi.mocked(Intl.DateTimeFormat).mockRestore(); }
    }
    expect(record).not.toHaveBeenCalled();
  });

  it('banner published, analytics accepted but replay refused: no_consent', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn(['analytics']);
    await flushAll();
    expect(states(be)).toEqual(['no_consent']);
  });

  it('banner published, nothing chosen yet but exempt measurement on: no_consent', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg({ exempt_analytics: true }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await flushAll();
    expect(states(be)).toEqual(['no_consent']);
  });

  it('replay switched off in the project: disabled', async () => {
    const { be } = await accepted(baseCfg({ replay: { ...baseCfg().replay, enabled: false } }));
    await flushAll();
    expect(states(be)).toEqual(['disabled']);
  });

  it('sample rate 0 without triggers: not_sampled', async () => {
    const { be } = await accepted(baseCfg({ replay: { ...baseCfg().replay, sample_rate: 0 } }));
    await flushAll();
    expect(states(be)).toEqual(['not_sampled']);
    expect(record).not.toHaveBeenCalled();
  });

  it('triggers set and none fired: trigger_not_met; the next event after the trigger carries on', async () => {
    const { be, sdk } = await accepted(baseCfg({ replay: { ...baseCfg().replay, sample_rate: 0, triggers: { events: ['buy'] } } }));
    await tick(10);
    sdk.track('browse');
    sdk.track('buy'); // routed before the trigger fires: still trigger_not_met
    await until(() => record.mock.calls.length > 0);
    sdk.track('after');
    await flushAll();
    expect(states(be)).toEqual(['trigger_not_met']);
    const evs = sent(be);
    expect(evs.find((e) => e.event === 'browse')!.props.$replay).toBeUndefined(); // unchanged: not repeated
    expect(evs.find((e) => e.event === 'after')!.props.$replay).toBe('on');
  });

  it('recording: on, on every page view, not repeated on other events', async () => {
    const { be, sdk } = await accepted();
    await until(() => record.mock.calls.length > 0);
    sdk.track('click');
    history.pushState(null, '', '/next');
    await flushAll();
    expect(states(be)).toEqual(['on', 'on']);
    expect(sent(be).find((e) => e.event === 'click')!.props.$replay).toBeUndefined();
  });

  it('paused through the API: paused, and on again after resume', async () => {
    const { be, sdk } = await accepted();
    await until(() => record.mock.calls.length > 0);
    sdk.replay.pause();
    history.pushState(null, '', '/paused');
    sdk.replay.resume();
    history.pushState(null, '', '/resumed');
    await flushAll();
    expect(states(be)).toEqual(['on', 'paused', 'on']);
  });

  it('the recorder fails to start (rrweb setup error): the queued page view says script_blocked, and so do the next ones', async () => {
    record.mockReturnValue(undefined); // rrweb logs and swallows its own setup errors
    const { be } = await accepted(baseCfg(), { batchInterval: 60_000 });
    await until(() => record.mock.calls.length > 0);
    await tick(10);
    history.pushState(null, '', '/two');
    await tick(61_000);
    await flushAll();
    expect(states(be)).toEqual(['script_blocked', 'script_blocked']);
  });

  it('the recorder throws: the last $replay the server gets is script_blocked, whichever left first', async () => {
    record.mockImplementation(() => { throw new Error('old browser'); });
    const { be, sdk } = await accepted(baseCfg(), { batchInterval: 1 });
    await until(() => record.mock.calls.length > 0);
    await tick(10);
    sdk.track('later');
    await flushAll();
    const seen = sent(be).map((e) => e.props.$replay).filter(Boolean);
    expect(seen.at(-1)).toBe('script_blocked');
    expect(seen).not.toContain('paused');
  });

  it('a trigger fired but the recorder failed: script_blocked on the next page view, not trigger_not_met', async () => {
    record.mockImplementation(() => { throw new Error('blocked'); });
    const { be, sdk } = await accepted(baseCfg({ replay: { ...baseCfg().replay, sample_rate: 0, triggers: { events: ['buy'] } } }));
    await tick(10);
    sdk.track('buy');
    await until(() => record.mock.calls.length > 0);
    await tick(10);
    history.pushState(null, '', '/after-buy');
    await flushAll();
    expect(states(be)).toEqual(['trigger_not_met', 'script_blocked']);
  });

  it('the server refuses a chunk (403): the next page view says no_consent, never paused (the site paused nothing)', async () => {
    record.mockImplementation((o: { emit: (e: object) => void }) => { o.emit({ type: 4, data: {}, timestamp: Date.now() }); o.emit({ type: 2, data: {}, timestamp: Date.now() }); return () => {}; });
    const be = mockFetch(baseCfg({ consent: consentCfg() }), { replayStatus: () => 403 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await until(() => record.mock.calls.length > 0);
    await chunkRefused(be);
    await tick(10);
    history.pushState(null, '', '/after-403');
    await flushAll();
    expect(states(be)).toEqual(['on', 'no_consent']);
  });

  it('after a server refusal, resume() retries the recorder as before', async () => {
    record.mockImplementation((o: { emit: (e: object) => void }) => { o.emit({ type: 4, data: {}, timestamp: Date.now() }); o.emit({ type: 2, data: {}, timestamp: Date.now() }); return () => {}; });
    const be = mockFetch(baseCfg({ consent: consentCfg() }), { replayStatus: () => 403 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await chunkRefused(be);
    await tick(10);
    const before = record.mock.calls.length;
    sdk.replay.resume();
    await until(() => record.mock.calls.length > before);
    history.pushState(null, '', '/resumed');
    await flushAll();
    expect(states(be).at(-1)).toBe('on');
    expect(states(be)).not.toContain('paused');
  });

  it('a new session without a page view (tab left open past 30 min): its first event carries $replay', async () => {
    const { be, sdk } = await accepted(baseCfg({ replay: { ...baseCfg().replay, sample_rate: 0 } }));
    await flushAll();
    sdk.track('same-session');
    await tick(31 * 60_000);
    sdk.track('new-session');
    sdk.track('new-session-2');
    await flushAll();
    const evs = sent(be) as { event: string; props: Record<string, unknown>; session_id?: string }[];
    const first = evs.find((e) => e.event === '$pageview')!, later = evs.find((e) => e.event === 'new-session')!;
    expect(later.session_id).not.toBe(first.session_id);
    expect(evs.find((e) => e.event === 'same-session')!.props.$replay).toBeUndefined();
    expect(later.props.$replay).toBe('not_sampled');
    expect(evs.find((e) => e.event === 'new-session-2')!.props.$replay).toBeUndefined();
  });

  it('config never confirmed (fetch fails, cached one only): no $replay, no recorder', async () => {
    const be = mockFetch(baseCfg());
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (String(url).includes('/i/v1/config') ? Promise.reject(new TypeError('offline')) : inner(url, init))));
    // A stored choice of the same policy version: the cached config is trusted, events flow, but the fresh one never arrives.
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c1', v: 1, t: Date.now(), c: { necessary: true, analytics: true, replay: true } }));
    localStorage.setItem('pt_cfg', JSON.stringify({ t: Date.now(), c: baseCfg({ consent: consentCfg() }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await flushAll();
    expect(sent(be).filter((e) => e.event === '$pageview')).toHaveLength(1);
    expect(states(be)).toEqual([undefined]);
    expect(record).not.toHaveBeenCalled();
  });
});
