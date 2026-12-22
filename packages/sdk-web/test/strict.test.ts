// The strict exempt measurement: what a project with exempt measurement on sends while the visitor has not accepted analytics,
// and how the visitor refuses it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteConfig } from '@sheeptrack/protocol';
import { baseCfg, consentCfg, lazyLoad, load, mockFetch, restoreHistory, tick, until, useTimers } from './helpers.js';
import { noCampaign } from '@sheeptrack/protocol';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: true };
const exempt = (over: object = {}) => baseCfg({ consent: consentCfg({ exempt_analytics: true, ...over }) });
/** A project without a banner: the settings come in `measurement`, `consent` stays null for older SDKs. */
const noBanner = (m: Partial<NonNullable<RemoteConfig['measurement']>> = {}) => baseCfg({ measurement: { exempt_analytics: true, respect_gpc: true, validity_days: 180, ...m } });
const sent = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch);
const names = (be: ReturnType<typeof mockFetch>) => sent(be).map((e: any) => e.event);
const bannerButtons = () => [...(document.querySelector('[data-pt-consent]')?.shadowRoot?.querySelectorAll('button') ?? [])];
const at = (url: string) => history.replaceState(null, '', url);
const tz = (zone: string) => {
  const real = Intl.DateTimeFormat;
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...a: any[]) => Object.assign(new real(...a), { resolvedOptions: () => ({ timeZone: zone }) })) as any);
};
async function start(cfg: RemoteConfig, o: object = {}) {
  const be = mockFetch(cfg);
  const sdk = await load();
  sdk.init('pk', { ...opts, ...o });
  await tick(10);
  return { be, sdk };
}
/** Lets the lazy strict.js load, then sends what is queued. */
const settle = async () => { await lazyLoad(); await tick(6000); };

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); document.body.innerHTML = ''; at('/'); });
afterEach(() => {
  delete (navigator as any).globalPrivacyControl;
  Reflect.deleteProperty(document, 'referrer');
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('what the strict measurement sends', () => {
  it('no campaign parameter anywhere in the request, a referrer cut to its site, the event marked $strict', async () => {
    at('/p?utm_source=news&utm%5Fmedium=mail&utm%255Fterm=x&ref=1&next=%2Fx%3Futm_campaign%3Dc&gclid=g1&fbclid=f1&MSCLKID=m1#/r?utm_content=t');
    Object.defineProperty(document, 'referrer', { value: 'https://news.example/article?id=3&utm_source=x', configurable: true });
    const { be } = await start(exempt());
    await settle();
    const body = JSON.stringify(be.events().map((c) => c.body));
    expect(body).not.toMatch(/utm|gclid|fbclid|msclkid|campaign/i);
    const [e] = sent(be);
    expect(e.props).toMatchObject({ url: `${location.origin}/p?ref=1`, referrer: 'https://news.example/', $strict: true });
  });

  it('a campaign in the hash, in an encoded path or in a later page of a single-page app is dropped too; a plain hash route stays', () => {
    expect(noCampaign('https://s.example/a#utm_source=x')).toBe('https://s.example/a');
    expect(noCampaign('https://s.example/a#%3Futm_source%3Dx')).toBe('https://s.example/a');
    expect(noCampaign('https://s.example/a%3Futm_source%3Dx')).toBe('https://s.example/a');
    expect(noCampaign('https://s.example/a#/cart')).toBe('https://s.example/a#/cart');
    expect(noCampaign('https://s.example/a?page=2&_ga=1.2&mc_cid=9')).toBe('https://s.example/a?page=2');
    expect(noCampaign('not a url')).toBe('');
  });

  it('on navigation the referrer is the site itself, never the previous address', async () => {
    at('/landing?utm_source=ad');
    const { be } = await start(exempt());
    history.pushState(null, '', '/next');
    await settle();
    const [, second] = sent(be);
    expect(second.props).toMatchObject({ url: `${location.origin}/next`, referrer: `${location.origin}/`, $strict: true });
    expect(second.props.utm_source).toBeUndefined();
  });

  it('page views, clicks and scroll depth only: custom events, errors, rage clicks and console are not sent', async () => {
    const { be, sdk } = await start(exempt(), { autocapture: true, errors: true, console: ['error'] as const });
    sdk.track('signup', { plan: 'pro' });
    // A synthetic click is not trusted, so the SDK ignores it: the click and frustration events are sent through their names.
    for (const n of ['$autocapture', '$scroll_depth', '$rageclick', '$deadclick', '$errorclick', '$web_vitals', '$network']) sdk.track(n, { selector: 'button' });
    dispatchEvent(new ErrorEvent('error', { error: new Error('boom'), message: 'boom' }));
    console.error('secret');
    await settle();
    expect(names(be)).toEqual(['$pageview', '$autocapture', '$scroll_depth']);
    expect(sent(be).every((e: any) => e.props.$strict === true)).toBe(true);
  });

  it('debug mode explains once that custom events are dropped; not without debug, nor without exempt measurement', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const said = () => info.mock.calls.filter((c) => /Exempt measurement is on.*Custom events/.test(String(c[0]))).length;
    const { sdk } = await start(exempt(), { debug: true });
    sdk.track('a'); sdk.track('b');
    await until(() => said() > 0);
    await tick(10);
    expect(said()).toBe(1);
    info.mockClear();
    for (const [cfg, debug] of [[exempt(), false], [baseCfg({ consent: consentCfg() }), true]] as const) {
      const other = await start(cfg, { debug });
      other.sdk.track('a');
      await lazyLoad();
      vi.clearAllTimers();
    }
    expect(said()).toBe(0);
  });

  it('flags give their default and nothing is asked or sent; after "Accept" they are evaluated and their exposure sent once', async () => {
    const flags = [{ key: 'ab', active: true, rollout_percent: 100, groups: [], variants: [{ key: 'b', rollout_percent: 100 }] }];
    const be = mockFetch(exempt(), { flags });
    const sdk = await load();
    sdk.init('pk', opts);
    const cb = vi.fn();
    sdk.flags.onChange(cb);
    await tick(10);
    expect([sdk.flags.isEnabled('ab'), sdk.flags.getVariant('ab'), sdk.flags.getPayload('ab')]).toEqual([false, undefined, undefined]);
    await settle();
    expect(be.calls.filter((c) => c.url.includes('/flags'))).toHaveLength(0);
    expect(names(be)).not.toContain('$feature_flag_called');
    sdk.optIn();
    await tick(10);
    expect(sdk.flags.isEnabled('ab')).toBe(true);
    expect(sdk.flags.getVariant('ab')).toBe('b');
    await tick(6000);
    expect(names(be).filter((n: string) => n === '$feature_flag_called')).toHaveLength(1);
    expect(cb).toHaveBeenCalled();
  });
  it('a withdrawal while the flag definitions are on their way posts nothing', async () => {
    const be = mockFetch(exempt());
    const inner = fetch;
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn();
    await tick(10);
    vi.stubGlobal('fetch', async (u: any, i: any) => { if (String(u).includes('/flags/definitions')) await gate; return inner(u, i); });
    sdk.flags.isEnabled('x'); // starts a reload that waits for the definitions
    await tick(10);
    sdk.optIn([]); // back to the strict measurement
    open();
    await tick(100);
    expect(be.calls.filter((c) => new URL(c.url).pathname === '/i/v1/flags')).toHaveLength(0);
  });
});

describe('when it applies', () => {
  it('without a banner, through the measurement settings of the project', async () => {
    const { be, sdk } = await start(noBanner());
    sdk.track('x');
    await settle();
    expect(names(be)).toEqual(['$pageview']);
    expect(localStorage.length).toBe(0);
  });

  it('exempt measurement off and no banner: the in-memory measurement of before, custom events included', async () => {
    for (const cfg of [baseCfg(), noBanner({ exempt_analytics: false })]) {
      const { be, sdk } = await start(cfg);
      sdk.track('x');
      await tick(6000);
      expect(names(be)).toEqual(['$pageview', 'x']);
      expect(sent(be)[0].props.$strict).toBeUndefined();
      vi.clearAllTimers();
    }
  });

  it('for a visitor outside the regions of the banner', async () => {
    tz('Asia/Tokyo');
    const { be, sdk } = await start(exempt({ regions: 'eu' }));
    sdk.track('x');
    await settle();
    expect(names(be)).toEqual(['$pageview']);
    expect(bannerButtons()).toHaveLength(0);
  });

  it('GPC or Do Not Track stops it, and the measurement without banner, when respect_gpc is on', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    for (const cfg of [baseCfg(), noBanner(), noBanner({ exempt_analytics: false }), exempt()]) {
      const { be, sdk } = await start(cfg);
      sdk.track('x');
      await settle();
      expect(be.events()).toHaveLength(0);
      vi.clearAllTimers();
    }
    const { be } = await start(noBanner({ respect_gpc: false }));
    await settle();
    expect(names(be)).toEqual(['$pageview']);
  });

  it('a banner refusal of an earlier version (no mark) keeps the strict measurement; without a banner it stays a refusal', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
    const a = await start(exempt());
    await settle();
    expect(names(a.be)).toEqual(['$pageview']);
    vi.clearAllTimers();
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 0, t: Date.now(), c: { necessary: true } }));
    const b = await start(noBanner());
    await settle();
    expect(b.be.events()).toHaveLength(0);
  });
});

describe('the visitor refuses it', () => {
  it('optOut() stops it, and the refusal holds on the next load, after a new banner version, until the validity ends', async () => {
    const { be, sdk } = await start(exempt());
    sdk.optOut();
    history.pushState(null, '', '/after');
    await settle();
    expect(be.events()).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('pt_consent')!)).toMatchObject({ x: 1 });
    vi.clearAllTimers();
    const next = await start(exempt({ version: 2 }));
    await settle();
    expect(next.be.events()).toHaveLength(0);
    vi.clearAllTimers();
    vi.setSystemTime(Date.now() + 181 * 864e5);
    const later = await start(exempt({ version: 2 }));
    await settle();
    expect(names(later.be)).toEqual(['$pageview']);
  });

  it('optOut() without a banner stops it for 180 days', async () => {
    const { be, sdk } = await start(noBanner());
    sdk.optOut();
    await settle();
    expect(be.events()).toHaveLength(0);
    vi.clearAllTimers();
    const next = await start(noBanner());
    await settle();
    expect(next.be.events()).toHaveLength(0);
  });

  it('the banner shows its own small control when the exempt measurement is on, and it stops the measurement too', async () => {
    const texts = { en: { ...consentCfg()!.texts.en, refuse_measurement: 'Also refuse audience measurement' } };
    const { be } = await start(exempt({ texts }));
    await until(() => bannerButtons().length > 0);
    const buttons = bannerButtons();
    expect(buttons.map((b) => b.textContent)).toEqual(['Reject all', 'Customize', 'Accept all', 'Also refuse audience measurement']);
    buttons[3].click();
    history.pushState(null, '', '/after');
    await settle();
    expect(names(be)).toEqual([]); // the first page view was still queued: it goes with the refusal
    expect(JSON.parse(localStorage.getItem('pt_consent')!)).toMatchObject({ x: 1, c: { analytics: false } });
    expect(be.calls.find((c) => c.url.endsWith('/consent'))!.body.choices).toMatchObject({ analytics: false, replay: false });
  });

  it('no such control without exempt measurement, nor without its text', async () => {
    const texts = { en: { ...consentCfg()!.texts.en, refuse_measurement: 'Also refuse audience measurement' } };
    await start(baseCfg({ consent: consentCfg({ texts }) }));
    await until(() => bannerButtons().length > 0);
    expect(bannerButtons()).toHaveLength(3);
    document.body.innerHTML = '';
    vi.clearAllTimers();
    await start(exempt());
    await until(() => bannerButtons().length > 0);
    expect(bannerButtons()).toHaveLength(3);
  });

  it('another tab that refuses it stops this tab', async () => {
    const { be, sdk } = await start(exempt());
    await settle();
    const before = be.events().length;
    const ck = { id: 'c', v: 1, t: Date.now(), c: { necessary: true }, x: 1 };
    localStorage.setItem('pt_consent', JSON.stringify(ck));
    dispatchEvent(new StorageEvent('storage', { key: 'pt_consent' }));
    sdk.track('$pageview');
    await settle();
    expect(be.events()).toHaveLength(before);
  });
});

describe('consent given or withdrawn on the page', () => {
  it('accepting later resumes the full measurement: the page view already counted is not sent twice', async () => {
    at('/shop?utm_source=ad');
    const { be, sdk } = await start(exempt());
    await settle();
    sdk.optIn();
    sdk.track('signup');
    await tick(6000);
    const evs = sent(be);
    expect(evs.map((e: any) => [e.event, e.props.$strict])).toEqual([['$pageview', true], ['signup', undefined]]);
    expect(evs[1].props.utm_source).toBe('ad'); // the campaign of the page, kept in memory, comes back with the consent
  });

  it('withdrawing it goes back to the strict measurement', async () => {
    const { be, sdk } = await start(exempt());
    sdk.optIn();
    await tick(10);
    sdk.optIn([]); // every category refused, the exempt measurement goes on
    sdk.track('signup');
    history.pushState(null, '', '/after');
    await settle();
    const last = sent(be).at(-1);
    expect(names(be)).not.toContain('signup');
    expect(last).toMatchObject({ event: '$pageview', props: { $strict: true } });
  });
});
