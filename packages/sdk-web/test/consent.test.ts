import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTimers, baseCfg, cfgCache, consentCfg, load, mockFetch, tick, until } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };
let writes: string[];
beforeEach(() => {
  useTimers(); localStorage.clear(); document.body.innerHTML = ''; document.cookie = '';
  writes = [];
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) { writes.push(k); return set.call(this, k, v); });
});
afterEach(() => { delete (navigator as any).globalPrivacyControl; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const bannerButtons = () => [...(document.querySelector('[data-pt-consent]')?.shadowRoot?.querySelectorAll('button') ?? [])];
/** The banner once it is on screen (its module is imported lazily). */
const shown = async () => { await until(() => bannerButtons().length > 0); return bannerButtons(); };

describe('consent', () => {
  it('writes nothing and sends nothing before the choice; shows 3 equal buttons', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x'); sdk.identify('u1', { a: 1 });
    await tick(6000);
    expect(writes).toEqual([]);
    expect(be.calls.filter((c) => !c.url.includes('config'))).toHaveLength(0);
    expect(document.cookie).toBe('');
    const b = await shown();
    expect(b.map((x) => x.textContent)).toEqual(['Reject all', 'Customize', 'Accept all']);
    expect(document.querySelector('[data-pt-consent]')!.shadowRoot!.querySelector('[role=dialog]')).not.toBeNull();
  });

  it('a colour the browser does not know is ignored (it would leave the banner transparent), valid ones are kept', async () => {
    vi.stubGlobal('CSS', { supports: (_p: string, v: string) => v !== '#12345' });
    mockFetch(baseCfg({ consent: consentCfg({ style: { primary: '#12345', background: '#12345', text: '#112233' } }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    await shown();
    const st = document.querySelector('[data-pt-consent]')!.shadowRoot!.querySelector<HTMLElement>('.w')!.style;
    expect(['--p', '--pf', '--bg', '--fg'].map((k) => st.getPropertyValue(k))).toEqual(['', '', '', '#112233']);
  });

  it('accept all: proof first, then events, persistence on, pending identify applied', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('before'); sdk.identify('u1', { plan: 'pro' });
    (await shown())[2].click();
    await tick(6000);
    const urls = be.calls.filter((c) => !c.url.includes('config')).map((c) => c.url.replace('https://st.test', ''));
    expect(urls[0]).toBe('/i/v1/consent');
    expect(be.calls.find((c) => c.url.endsWith('/consent'))!.body.choices).toMatchObject({ analytics: true, replay: true, personalization: true });
    const evs = be.events().flatMap((c) => c.body.batch);
    expect(evs.map((e: any) => e.event)).toEqual(['before', '$identify']);
    expect(evs[1]).toMatchObject({ distinct_id: 'u1', identified: true, anonymous_id: evs[0].distinct_id });
    expect(be.events()[0].body.consent.id).toBeTruthy();
    expect(localStorage.getItem('pt_id')).toBeTruthy();
    expect(be.calls.find((c) => c.url.endsWith('/consent'))!.keepalive).toBe(true); // survives a navigation right after Accept
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBeUndefined(); // acknowledged
  });

  it('a proof never acknowledged is re-sent on the next load, before any replay chunk', async () => {
    let st = 503;
    const be = mockFetch(baseCfg({ consent: consentCfg() }), { consentStatus: () => st });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    (await shown())[2].click();
    await tick(120_000); // 6 tries, all failed
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBe('banner');
    expect(be.calls.some((c) => c.url.includes('/replay/'))).toBe(false); // the first chunk waits for the proof
    st = 202; be.calls.length = 0;
    const next = await load();
    next.init('pk', opts);
    await tick(10);
    const proofs = be.calls.filter((c) => c.url.endsWith('/consent'));
    expect(proofs).toHaveLength(1);
    expect(proofs[0].body).toMatchObject({ source: 'banner', choices: { analytics: true } });
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBeUndefined();
  });

  it.each([['Asia/Nicosia', 3], ['Atlantic/Canary', 3], ['America/Cayenne', 3], ['Indian/Reunion', 3], ['Europe/Paris', 3], ['America/New_York', 0], ['Asia/Tokyo', 0]])(
    "regions 'eu': %s gets %i banner buttons", async (tz, n) => {
      const real = Intl.DateTimeFormat;
      vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...a: any[]) => Object.assign(new real(...a), { resolvedOptions: () => ({ timeZone: tz }) })) as any);
      mockFetch(baseCfg({ consent: consentCfg({ regions: 'eu' }) }));
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      expect(bannerButtons()).toHaveLength(n);
    });

  it('refusal is remembered, nothing is sent, no persistent id', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    (await shown())[0].click();
    sdk.track('y');
    await tick(6000);
    expect(be.events()).toHaveLength(0);
    expect(localStorage.getItem('pt_id')).toBeNull();
    expect(JSON.parse(localStorage.getItem('pt_consent')!).c.analytics).toBe(false);
    expect(be.calls.find((c) => c.url.endsWith('/consent'))!.body.choices).toMatchObject({ necessary: true, analytics: false, replay: false });
  });

  describe('page view of a page accepted after a refusal', () => {
    const names = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch).map((e: any) => e.event);
    const start = async (o: object = {}, consent: object = {}) => {
      const be = mockFetch(baseCfg({ consent: consentCfg(consent) }));
      const sdk = await load();
      sdk.init('pk', { ...opts, pageviews: true, ...o });
      await tick(10);
      return { be, sdk };
    };

    it('is sent once when the refusal was made on this page', async () => {
      const { be, sdk } = await start();
      sdk.optOut();
      await tick(6000);
      expect(names(be)).toEqual([]);
      sdk.optIn();
      sdk.track('x');
      await tick(6000);
      expect(names(be)).toEqual(['$pageview', 'x']);
      sdk.optIn(['analytics']); // changing the choice again does not count the page twice
      await tick(6000);
      expect(names(be)).toEqual(['$pageview', 'x']);
    });

    it('is sent once when the refusal comes from an earlier visit', async () => {
      localStorage.setItem('pt_consent', JSON.stringify({ id: 'c1', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
      const { be, sdk } = await start();
      await tick(6000);
      expect(names(be)).toEqual([]);
      sdk.optIn();
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
    });

    it('is sent once, not twice, when the first choice is to accept', async () => {
      const { be, sdk } = await start();
      sdk.optIn();
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
    });

    it('is not sent when page views are turned off', async () => {
      const { be, sdk } = await start({ pageviews: false });
      sdk.optOut();
      sdk.optIn();
      await tick(6000);
      expect(names(be)).toEqual([]);
    });

    it('is sent once in full when optOut() dropped the exempt one before it left', async () => {
      const { be, sdk } = await start({}, { exempt_analytics: true });
      sdk.optOut(); // the strict page view was still queued: it goes with the refusal of the exempt measurement
      sdk.optIn();
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
      expect(be.events()[0].body.batch[0].props.$strict).toBeUndefined();
    });

    it('is not sent again when the exempt measurement already sent it', async () => {
      const { be, sdk } = await start({}, { exempt_analytics: true });
      await tick(6000);
      sdk.optOut();
      sdk.optIn();
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
      expect(be.events()[0].body.batch[0].props.$strict).toBe(true);
    });
  });

  it('withdrawal removes the id and empties the offline queue', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }), { status: () => 503 });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn();
    await tick(10);
    sdk.track('offline');
    await tick(1500);
    expect(localStorage.getItem('pt_q')).toContain('offline');
    sdk.optOut();
    await tick(10);
    for (const k of ['pt_id', 'pt_q', 'pt_s', 'pt_u']) expect(localStorage.getItem(k)).toBeNull();
    const sent = be.events().length;
    await tick(120_000);
    expect(be.events().length).toBe(sent); // nothing resent after withdrawal
    expect(be.calls.filter((c) => c.url.endsWith('/consent')).pop()!.body.source).toBe('withdraw');
  });

  it('asks again when the policy version changes or the choice expires', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    mockFetch(baseCfg({ consent: consentCfg({ version: 2 }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(await shown()).toHaveLength(3);
  });

  it('exempt mode keeps measuring without any persistent write, strictly (no custom event)', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg({ exempt_analytics: true, enabled: false }) }));
    const sdk = await load();
    sdk.init('pk', { ...opts, pageviews: true });
    await tick(10);
    sdk.track('x');
    await tick(6000);
    expect(be.events().flatMap((c) => c.body.batch).map((e: any) => [e.event, e.props.$strict])).toEqual([['$pageview', true]]);
    expect(writes).toEqual([]);
    expect(localStorage.length).toBe(0);
    expect(bannerButtons()).toHaveLength(0);
  });

  describe('exempt measurement with a banner (FR-CMP-04)', () => {
    const exempt = () => baseCfg({ consent: consentCfg({ exempt_analytics: true }) });
    const names = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch).map((e: any) => e.event);
    // The strict measurement keeps page views (and clicks, scroll depth) only: the tests navigate instead of calling track().
    const go = (path: string) => history.pushState(null, '', path);
    const pv = { ...opts, pageviews: true };
    afterEach(() => history.replaceState(null, '', '/'));

    it('measures in memory before any choice and still shows the banner', async () => {
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', pv);
      await tick(10);
      sdk.track('x');
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
      expect(writes).toEqual([]);
      expect(await shown()).toHaveLength(3);
    });

    it('a refusal does not stop it: same in-memory id and session, nothing persistent, no replay, no identified event', async () => {
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', pv);
      await tick(10);
      (await shown())[0].click();
      go('/after');
      sdk.identify('u1', { plan: 'pro' });
      await tick(10_000);
      const evs = be.events().flatMap((c) => c.body.batch);
      expect(evs.map((e: any) => e.event)).toEqual(['$pageview', '$pageview']);
      expect(evs[1].distinct_id).toBe(evs[0].distinct_id); // refusing did not split the visit in two
      expect(evs[1].session_id).toBe(evs[0].session_id);
      expect(evs.some((e: any) => e.identified)).toBe(false);
      expect([...new Set(writes)]).toEqual(['pt_consent']); // only the refusal and its acknowledgement
      for (const k of ['pt_id', 'pt_s', 'pt_q', 'pt_u']) expect(localStorage.getItem(k)).toBeNull();
      expect(be.calls.some((c) => c.url.includes('/replay/'))).toBe(false);
      expect(be.calls.find((c) => c.url.endsWith('/consent'))!.body.choices).toMatchObject({ analytics: false, replay: false, personalization: false });
      expect(be.events().at(-1)!.body.consent).toMatchObject({ categories: { analytics: true, replay: false, personalization: false } });
      expect(be.events().at(-1)!.body.consent.id).toBeTruthy();
    });

    it('a stored refusal keeps measuring on the next load, with no write', async () => {
      localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
      writes.length = 0;
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', pv);
      await tick(6000);
      expect(names(be)).toEqual(['$pageview']);
      expect(writes).toEqual([]);
      expect(bannerButtons()).toHaveLength(0);
    });

    it.each([['before the choice', false], ['after a stored refusal', true]])('GPC stops it %s', async (_n, stored) => {
      Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
      if (stored) localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      sdk.track('x');
      await tick(6000);
      expect(be.events()).toHaveLength(0);
      expect(bannerButtons()).toHaveLength(0);
    });

    it('personalization without analytics never identifies in the anonymous measurement', async () => {
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      sdk.optIn(['personalization']);
      await tick(10);
      sdk.identify('u1', { plan: 'pro' });
      sdk.track('$pageview');
      await tick(10_000);
      const evs = be.events().flatMap((c) => c.body.batch);
      expect(evs.map((e: any) => e.event)).toEqual(['$pageview']);
      expect(evs[0].identified).toBeUndefined();
      expect(evs[0].distinct_id).toMatch(/^anon_/);
      expect(localStorage.getItem('pt_u')).toBeNull();
    });

    it('a pending identify is applied once analytics is accepted too', async () => {
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      sdk.optIn(['personalization']);
      await tick(10);
      sdk.identify('u1');
      sdk.optIn(['analytics', 'personalization']);
      await tick(6000);
      expect(be.events().flatMap((c) => c.body.batch).map((e: any) => e.event)).toContain('$identify');
    });

    it('a stored refusal stays a refusal once the banner is switched off or the visitor is outside its regions', async () => {
      localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
      for (const over of [{ enabled: false }, { regions: 'eu' }]) {
        if ('regions' in over) {
          const real = Intl.DateTimeFormat;
          vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...a: any[]) => Object.assign(new real(...a), { resolvedOptions: () => ({ timeZone: 'Asia/Tokyo' }) })) as any);
        }
        const be = mockFetch(baseCfg({ consent: consentCfg({ exempt_analytics: true, ...over }) }));
        const sdk = await load();
        sdk.init('pk', opts);
        await tick(10);
        sdk.track('x');
        await tick(6000);
        expect(be.events()).toHaveLength(0);
      }
    });

    it('a refusal alone still sends nothing when the project is not exempt (unchanged)', async () => {
      const be = mockFetch(baseCfg({ consent: consentCfg({ exempt_analytics: false }) }));
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      (await shown())[0].click();
      sdk.track('x');
      await tick(6000);
      expect(be.events()).toHaveLength(0);
    });

    it('accepting afterwards switches to the persistent id and keeps the events already measured', async () => {
      const be = mockFetch(exempt());
      const sdk = await load();
      sdk.init('pk', pv);
      await tick(10);
      (await shown())[2].click();
      sdk.track('after');
      await tick(6000);
      const evs = be.events().flatMap((c) => c.body.batch);
      expect(evs.map((e: any) => [e.event, e.props.$strict])).toEqual([['$pageview', true], ['after', undefined]]);
      expect(evs.map((e: any) => e.distinct_id)).toEqual(Array(2).fill(localStorage.getItem('pt_id')!.replace(/"/g, '')));
    });

    it('a batch being retried when the persistent choice is withdrawn is not sent again, though the exempt measurement goes on', async () => {
      const be = mockFetch(exempt(), { status: () => 503 });
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      sdk.optIn();
      await tick(10);
      sdk.track('persisted');
      await tick(6000); // first attempt: 503, now sleeping before the retry
      const before = be.events().length;
      expect(before).toBeGreaterThanOrEqual(1);
      sdk.optIn([]); // a refusal of every category: the exempt measurement goes on (optOut() would stop it too)
      await tick(10 * 60_000);
      expect(be.events().slice(before).flatMap((c) => c.body.batch).filter((e: any) => e.event === 'persisted')).toHaveLength(0);
    });

    it('withdrawing a persistent choice forgets the old id and queue, then goes on anonymously', async () => {
      const be = mockFetch(exempt(), { status: () => 503 });
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      sdk.optIn();
      await tick(10);
      sdk.track('persisted');
      await tick(1500);
      const oldId = localStorage.getItem('pt_id')!.replace(/"/g, '');
      expect(localStorage.getItem('pt_q')).toContain('persisted');
      sdk.optIn([]);
      await tick(10);
      for (const k of ['pt_id', 'pt_q', 'pt_s', 'pt_u']) expect(localStorage.getItem(k)).toBeNull();
      sdk.track('later'); // dropped: a custom event
      sdk.track('$pageview');
      await tick(120_000);
      expect(be.events().flatMap((c) => c.body.batch).some((e: any) => e.event === 'later')).toBe(false);
      const sentIds = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$pageview').map((e: any) => e.distinct_id);
      expect(sentIds.length).toBeGreaterThan(0);
      expect(sentIds.every((i: string) => i !== oldId)).toBe(true);
      expect(be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === 'persisted' && e.distinct_id !== oldId)).toHaveLength(0);
    });
  });

  it('GPC counts as a refusal without a banner', async () => {
    Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(6000);
    expect(be.events()).toHaveLength(0);
    expect(bannerButtons()).toHaveLength(0);
  });

  it('activates blocked scripts only for accepted categories', async () => {
    document.body.innerHTML = '<script type="text/plain" data-pt-category="marketing">window.__m=1</script><script type="text/plain" data-pt-category="analytics">window.__a=1</script>';
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn(['analytics']);
    await tick(10);
    const types = [...document.querySelectorAll('script')].map((s) => `${s.getAttribute('data-pt-category')}:${s.type}`);
    expect(types).toEqual(['marketing:text/plain', 'null:']);
  });

  it('no replay request without replay consent, even if enabled and sampled', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn(['analytics']);
    await tick(10_000);
    expect(be.calls.some((c) => c.url.includes('/replay/'))).toBe(false);
  });

  it('a stored choice is ignored until the config is loaded: no script, no write, no send', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true, marketing: true } }));
    writes.length = 0;
    document.body.innerHTML = '<script type="text/plain" data-pt-category="marketing">window.__m=1</script>';
    const f = vi.fn((_u: string) => new Promise<Response>(() => {})); // config never answers
    vi.stubGlobal('fetch', f);
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.track('x');
    await tick(6000);
    expect(document.querySelector('script')!.type).toBe('text/plain');
    expect(writes).toEqual([]);
    expect(f.mock.calls.every(([u]) => String(u).includes('/config'))).toBe(true);
  });

  it.each([
    ['older than a day', () => cfgCache(baseCfg({ consent: consentCfg() }), Date.now() - 864e5 - 1)],
    ['dated in the future', () => cfgCache(baseCfg({ consent: consentCfg() }), Date.now() + 60_000)],
    ['without a timestamp (an older SDK)', () => JSON.stringify(baseCfg({ consent: consentCfg() }))],
    ['with a consent block of the wrong shape', () => cfgCache({ ...baseCfg(), consent: { version: 'x' } })],
  ])('a cached config %s is not trusted: the stored choice waits for the fresh one', async (_n, make) => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    localStorage.setItem('pt_cfg', make());
    vi.stubGlobal('fetch', vi.fn((_u: string) => new Promise<Response>(() => {}))); // the config never answers
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(sdk.consent.get()).toBeNull(); // no config, no consent
  });

  it('a cached config fresher than a day is used at once', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    localStorage.setItem('pt_cfg', cfgCache(baseCfg({ consent: consentCfg() }), Date.now() - 864e5 + 60_000));
    vi.stubGlobal('fetch', vi.fn((_u: string) => new Promise<Response>(() => {})));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(sdk.consent.get()).toMatchObject({ analytics: true });
  });

  it('the fresh config is stored with its fetch time', async () => {
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const s = JSON.parse(localStorage.getItem('pt_cfg')!);
    expect(typeof s.t).toBe('number');
    expect(s.c.project_id).toBe('p');
  });

  it.each([[1], [2]])('cached config is only a hint: version %i, script stays blocked until the fresh config confirms', async (fresh) => {
    const cached = baseCfg({ consent: consentCfg({ version: 1 }) });
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true, marketing: true } }));
    localStorage.setItem('pt_cfg', cfgCache(cached));
    document.body.innerHTML = '<script type="text/plain" data-pt-category="marketing">window.__m=1</script>';
    let answer!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (String(u).includes('/config') ? new Promise<Response>((r) => { answer = r; }) : new Response('', { status: 202 }))));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(document.querySelector('script')!.type).toBe('text/plain'); // cached config alone: still blocked
    answer(new Response(JSON.stringify(baseCfg({ consent: consentCfg({ version: fresh }) }))));
    await tick(10);
    const active = document.querySelector('script')!.type !== 'text/plain';
    expect(active).toBe(fresh === 1);
    expect(bannerButtons().length).toBe(fresh === 1 ? 0 : 3); // version changed: back to the banner
  });
});

const manageBtn = () => document.querySelector('[data-pt-consent-manage]')?.shadowRoot?.querySelector('button') ?? null;

describe('withdraw at any time', () => {
  it('after a choice, a floating "Manage" button reopens the banner with the current choices', async () => {
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect(manageBtn()).toBeNull(); // no choice yet: the banner itself is shown
    (await shown())[2].click(); // accept all
    await tick(1500);
    const m = manageBtn()!;
    expect(getComputedStyle(m).pointerEvents).toBe('auto'); // its wrapper lets clicks through to the page: the button must not
    expect(m.getAttribute('aria-label')).toBe('Manage');
    m.click();
    await tick(10);
    expect(manageBtn()).toBeNull(); // hidden while the banner is open
    const boxes = [...document.querySelector('[data-pt-consent]')!.shadowRoot!.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes.find((b) => b.id === 'pt-analytics')!.checked).toBe(true);
  });

  it('consent.get / onChange / pt:consent let the site gate its own tools', async () => {
    mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    const seen: unknown[] = [], events: unknown[] = [];
    addEventListener('pt:consent', (e) => events.push((e as CustomEvent).detail));
    sdk.consent.onChange((c) => seen.push(c));
    sdk.init('pk', opts);
    await tick(10);
    expect(sdk.consent.get()).toBeNull(); // no choice yet
    expect(seen).toEqual([]);
    (await shown())[0].click(); // reject all
    await tick(10);
    expect(sdk.consent.get()).toMatchObject({ necessary: true });
    expect(sdk.consent.get()!.analytics).toBeFalsy();
    sdk.optIn(['analytics']);
    await tick(10);
    expect(sdk.consent.get()).toMatchObject({ necessary: true, analytics: true });
    expect(seen).toHaveLength(2);
    expect(events).toEqual(seen);
  });

  it('a site link with data-pt-consent-open replaces the floating button and reopens the banner', async () => {
    mockFetch(baseCfg({ consent: consentCfg() }));
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: false } }));
    document.body.innerHTML = '<footer><a href="#" data-pt-consent-open>Manage my cookies</a></footer>';
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(1500);
    expect(manageBtn()).toBeNull();
    expect(bannerButtons()).toHaveLength(0);
    document.querySelector<HTMLAnchorElement>('[data-pt-consent-open]')!.click();
    await tick(10);
    expect(await shown()).toHaveLength(3);
  });

  it('takes its look from the page: font, colours and the first button', async () => {
    mockFetch(baseCfg({ consent: consentCfg() }));
    document.body.style.cssText = 'font-family: Georgia, serif; color: rgb(10, 20, 30); background-color: rgb(250, 240, 230)';
    document.body.innerHTML = '<button style="background-color: rgb(200, 0, 80); color: rgb(255, 255, 255); border-radius: 20px">Buy</button>';
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const w = document.querySelector('[data-pt-consent]')!.shadowRoot!.querySelector<HTMLElement>('.w')!;
    expect(w.style.getPropertyValue('--f')).toContain('Georgia');
    expect(w.style.getPropertyValue('--abg')).toBe('rgb(250, 240, 230)');
    expect(w.style.getPropertyValue('--ap')).toBe('rgb(200, 0, 80)');
    expect(w.style.getPropertyValue('--ar')).toBe('20px');
    document.body.style.cssText = '';
  });

  // A page with no readable colours (transparent background, no button) and no dashboard style: the banner falls back to
  // its built-in teal palette, the same values as the dashboard preview. happy-dom does not resolve var() fallbacks,
  // so the test reads the defaults from the shadow stylesheet and checks that nothing inline overrides them.
  for (const dark of [false, true]) {
    it(`falls back to the teal palette in ${dark ? 'dark' : 'light'} mode when the page gives no colours`, async () => {
      const mm = vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: dark && q.includes('dark'), media: q, onchange: null,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }) as MediaQueryList);
      mockFetch(baseCfg({ consent: consentCfg() }));
      document.body.style.cssText = 'background-color: transparent';
      document.body.innerHTML = '';
      const sdk = await load();
      sdk.init('pk', opts);
      await tick(10);
      const root = document.querySelector('[data-pt-consent]')!.shadowRoot!;
      const w = root.querySelector<HTMLElement>('.w')!;
      for (const k of ['--abg', '--afg', '--ap', '--apf', '--p', '--bg', '--fg']) expect(w.style.getPropertyValue(k)).toBe('');
      expect(w.classList.contains('d')).toBe(dark);
      const css = root.querySelector('style')!.textContent!;
      expect(css).toContain('var(--abg,#fff)');
      expect(css).toContain('var(--afg,#000)');
      expect(css).toContain('var(--ap,#007C80)');
      expect(css).toContain('var(--apf,#fff)');
      expect(css).toContain('.w.d{--abg:#1C1C1E;--afg:#fff;--ap:#3ED6D0;--apf:#000}');
      expect(css).not.toMatch(/004D40|hsl\(162/i);
      document.body.style.cssText = '';
      mm.mockRestore();
    });
  }
});

describe('rgb', () => {
  it('reads hex and computed colours, ignores transparent ones', async () => {
    const { rgb } = await import('../src/consent.js');
    expect(rgb('#ff8000')).toEqual([255, 128, 0]);
    expect(rgb('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
    expect(rgb('rgba(0, 0, 0, 0)')).toBeNull();
    expect(rgb('transparent')).toBeNull();
    expect(rgb('#fc0')).toEqual([255, 204, 0]);
  });
});

describe('onColor', () => {
  it('picks the better-contrast text colour (threshold ~0.179, not 0.4) and understands short hex', async () => {
    const { onColor } = await import('../src/consent.js');
    expect(onColor('#3b82f6')).toBe('#000'); // blue-500: white would be 3.7:1, black 5.7:1
    expect(onColor('#fc0')).toBe('#000');
    expect(onColor('#000')).toBe('#fff');
    expect(onColor('#1e3a8a')).toBe('#fff');
    expect(onColor('')).toBe('#fff');
  });

  it('resolves a colour name through the DOM (the browser knows yellow, not us); an unknown name or no document falls back to white', async () => {
    const { onColor } = await import('../src/consent.js');
    // happy-dom does not resolve colour names: stand in for the browser's computed style (rgb(), or '' for a name it does not know)
    const known: Record<string, string> = { yellow: 'rgb(255, 255, 0)', navy: 'rgb(0, 0, 128)' };
    vi.spyOn(window, 'getComputedStyle').mockImplementation(((el: HTMLElement) => ({ color: known[el.style.color] ?? '' })) as any);
    expect(onColor('yellow')).toBe('#000');
    expect(onColor('navy')).toBe('#fff');
    expect(onColor('not-a-colour')).toBe('#fff');
    expect(document.body.querySelectorAll('span').length).toBe(0); // the probe element is removed
    const doc = globalThis.document;
    vi.stubGlobal('document', undefined);
    try { expect(onColor('yellow')).toBe('#fff'); } finally { vi.stubGlobal('document', doc); }
  });
});

describe('consent proof failure', () => {
  it('a failing gzip does not block the proof nor the events queued behind it: both go out as plain text', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    const Real = CompressionStream;
    let n = 0;
    vi.stubGlobal('CompressionStream', function (this: unknown, f: CompressionFormat) { if (n++ === 0) throw new Error('gzip failed'); return new Real(f); }); // the first pack() is the proof's
    sdk.optIn();
    sdk.track('after-proof');
    await tick(6000);
    await until(() => be.events().some((c) => c.body.batch.some((e: any) => e.event === 'after-proof')));
    expect(be.calls.filter((c) => c.url.includes('/i/v1/consent'))).toHaveLength(1); // pack() falls back to plain text instead of throwing
    expect(be.events().flatMap((c) => c.body.batch).map((e: any) => e.event)).toContain('after-proof');
    expect(JSON.parse(localStorage.getItem('pt_consent')!).p).toBeUndefined(); // acknowledged
  });
});

it("clicks on SheepTrack's own banner and cookies button are not captured (they would be a hotspot in every heatmap)", async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { ...opts, autocapture: true });
  await tick(10);
  document.body.innerHTML = '<div data-pt-consent></div><div data-pt-consent-manage></div><a data-pt-consent-open href="#">Cookies</a>';
  for (const e of document.body.children) {
    const c = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(c, 'isTrusted', { value: true });
    e.dispatchEvent(c);
  }
  await tick(6000);
  const clicks = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$autocapture');
  expect(clicks.map((e: any) => e.props.tag)).toEqual(['a']); // the site's own link still counts
});

describe('banner language', () => {
  const base = consentCfg()!.texts.en;
  const texts = Object.fromEntries(['en', 'fr', 'pt', 'pt-BR', 'es-mx'].map((l) => [l, { ...base, accept_all: l }]));
  it.each([['pt-BR', 'pt-BR'], ['pt-PT', 'pt'], ['pt', 'pt'], ['es-ES', 'es-mx'], ['ES-MX', 'es-mx'], ['fr-CA', 'fr'], ['fil-PH', 'en'], ['de-DE', 'en']])('a browser in %s reads %s', async (language, want) => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(language);
    mockFetch(baseCfg({ consent: consentCfg({ texts }) }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    expect((await shown())[2].textContent).toBe(want);
  });
});
