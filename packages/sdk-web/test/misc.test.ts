import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlagDefinition } from '@sheeptrack/protocol';
import { cleanUrl, glob, redactText, SENSITIVE_PARAMS } from '../src/util.js';
import { createFlags } from '../src/flags.js';
import { show } from '../src/consent.js';
import { baseCfg, consentCfg, isolateListeners, lazyLoad, load, mockFetch, tick, until, useTimers } from './helpers.js';

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false, batchSize: 1000 };
isolateListeners();
beforeEach(() => { useTimers(); localStorage.clear(); document.body.innerHTML = ''; history.replaceState(null, '', '/'); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const all = (be: ReturnType<typeof mockFetch>) => be.events().flatMap((c) => c.body.batch);
const count = (be: ReturnType<typeof mockFetch>, ev: string) => all(be).filter((e: any) => e.event === ev).length;
const click = (el: Element) => { const e = new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 }); Object.defineProperty(e, 'isTrusted', { value: true }); el.dispatchEvent(e); };

describe('capture quotas refill (a single-page app is not a single page load)', () => {
  it('errors: 20 at once, then one more every 30 s', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, errors: true });
    await tick(10);
    for (let i = 0; i < 25; i++) dispatchEvent(new ErrorEvent('error', { message: 'e', error: new Error('e' + i) }));
    await lazyLoad();
    await tick(6000);
    await until(() => count(be, '$error') >= 20);
    expect(count(be, '$error')).toBe(20);
    await tick(10 * 60_000);
    dispatchEvent(new ErrorEvent('error', { message: 'later', error: new Error('later') }));
    await lazyLoad();
    await tick(6000);
    await until(() => count(be, '$error') >= 21);
    expect(count(be, '$error')).toBe(21);
  });

  it('console: 100 at once, then refilled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, console: ['error'] });
    await tick(10);
    for (let i = 0; i < 110; i++) console.error('m' + i);
    await tick(6000);
    await until(() => count(be, '$console') >= 100);
    expect(count(be, '$console')).toBe(100);
    await tick(20 * 60_000);
    console.error('later');
    await tick(6000);
    await until(() => count(be, '$console') >= 101);
    expect(count(be, '$console')).toBe(101);
  });

  it('network: 200 at once, then refilled', async () => {
    const be = mockFetch(baseCfg());
    const app = vi.fn(async () => new Response('x'));
    const real = fetch;
    vi.stubGlobal('fetch', (u: any, i: any) => (String(u).startsWith('https://app.test') ? app() : real(u, i)));
    const sdk = await load();
    sdk.init('pk', { ...opts, network: true });
    await tick(10);
    for (let i = 0; i < 210; i++) await fetch('https://app.test/a' + i);
    await tick(6000);
    await until(() => count(be, '$network') >= 200);
    expect(count(be, '$network')).toBe(200);
    await tick(30 * 60_000);
    await fetch('https://app.test/later');
    await tick(6000);
    await until(() => count(be, '$network') >= 201);
    expect(count(be, '$network')).toBe(201);
  });

  it('clicks: 500 at once, then refilled', async () => {
    document.body.innerHTML = '<button id="b">x</button>';
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, autocapture: true, frustration: false });
    await tick(10);
    for (let i = 0; i < 510; i++) click(document.getElementById('b')!);
    await tick(6000);
    await until(() => count(be, '$autocapture') >= 500);
    expect(count(be, '$autocapture')).toBe(500);
    await tick(60 * 60_000);
    click(document.getElementById('b')!);
    await tick(6000);
    await until(() => count(be, '$autocapture') >= 501);
    expect(count(be, '$autocapture')).toBe(501);
  });
});

describe('identify', () => {
  it('a second, different user starts with no trait of the first; the same user keeps merging', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    sdk.optIn();
    await tick(10);
    sdk.identify('u1', { a: 1 });
    sdk.identify('u1', { c: 3 });
    expect(JSON.parse(localStorage.getItem('pt_u')!)).toEqual({ u: 'u1', tr: { a: 1, c: 3 } });
    sdk.identify('u2', { b: 2 });
    expect(JSON.parse(localStorage.getItem('pt_u')!)).toEqual({ u: 'u2', tr: { b: 2 } });
    for (const bad of ['', null, NaN, {}, true] as any[]) sdk.identify(bad, { z: 1 });
    expect(JSON.parse(localStorage.getItem('pt_u')!).u).toBe('u2'); // no id: ignored
    await tick(6000);
    await until(() => count(be, '$identify') >= 3);
    expect(all(be).filter((e: any) => e.event === '$identify').map((e: any) => [e.distinct_id, e.traits])).toEqual([['u1', { a: 1 }], ['u1', { c: 3 }], ['u2', { b: 2 }]]);
  });
});

describe('scripts released by consent', () => {
  it('keep their CSP nonce (read from the property: the attribute is empty on a live element) and the order they were written in', async () => {
    const be = mockFetch(baseCfg({ consent: consentCfg() }));
    const mk = (src: string, extra: (s: HTMLScriptElement) => void = () => {}) => {
      const s = document.createElement('script');
      s.type = 'text/plain'; s.dataset.ptCategory = 'analytics'; s.src = src; extra(s);
      document.body.append(s);
    };
    mk('https://x.test/a.js', (s) => { s.nonce = 'N1'; s.removeAttribute('nonce'); });
    mk('https://x.test/b.js', (s) => s.setAttribute('async', ''));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.optIn(['analytics']);
    await tick(10);
    expect(be.calls.length).toBeGreaterThan(0);
    const [a, b] = [...document.querySelectorAll('script')];
    expect(a.getAttribute('type')).toBeNull();
    expect(a.nonce).toBe('N1');
    expect(a.async).toBe(false);
    expect(b.async).toBe(true); // it asked for it
  });
});

describe('dead clicks', () => {
  it('a click on an anchor to "#" (it only scrolls) is not a dead click; a button doing nothing still is', async () => {
    document.body.innerHTML = '<a id="top" href="#">top</a><a id="sec" href="#section">s</a><button id="b">b</button>';
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, autocapture: true });
    await tick(10);
    click(document.getElementById('top')!); click(document.getElementById('sec')!);
    await tick(1200);
    click(document.getElementById('b')!);
    await tick(7000);
    await until(() => count(be, '$autocapture') >= 3);
    expect(count(be, '$deadclick')).toBe(1);
    expect(all(be).find((e: any) => e.event === '$deadclick').props.selector).toBe('button#b');
  });
});

describe('replay triggers: url patterns', () => {
  it('glob: * is any run, the rest is literal, nothing else is special', () => {
    expect(glob('/checkout*', '/checkout/step-2?x=1')).toBe(true);
    expect(glob('/a/*/b', '/a/x/y/b')).toBe(true);
    expect(glob('/a/*/b', '/a/b')).toBe(false);
    expect(glob('*', '')).toBe(true);
    expect(glob('', '')).toBe(true);
    expect(glob('', '/')).toBe(false);
    expect(glob('/exact', '/exact/')).toBe(false);
    expect(glob('/a.b', '/aXb')).toBe(false); // "." is a dot
    expect(glob('/(x)+?', '/(x)+?')).toBe(true);
    expect(glob('**a***', 'ba')).toBe(true);
  });
  it('a pattern such as *a*a*a*a*a*b on a long path answers at once (a RegExp would run for minutes)', () => {
    const t0 = Date.now();
    expect(glob('*a*a*a*a*a*a*a*a*a*a*b', '/' + 'a'.repeat(5000))).toBe(false);
    expect(glob('*a*a*a*a*a*a*a*a*a*a*b', '/' + 'a'.repeat(5000) + 'b')).toBe(true);
    expect(glob('*'.repeat(1000) + 'x', 'y')).toBe(false); // too long: refused, not run
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('sensitive data in what is recorded', () => {
  it('more query parameters are dropped from every URL', () => {
    for (const k of ['jwt', 'bearer', 'refresh', 'client_secret', 'phone', 'q', 'search']) expect(SENSITIVE_PARAMS).toContain(k);
    expect(cleanUrl('https://x.test/p?q=jane&search=a&phone=0600&jwt=a.b.c&ok=1', SENSITIVE_PARAMS)).toBe('https://x.test/p?ok=1');
  });

  it('e-mail addresses, Bearer tokens and JWTs are masked in the text of errors and console output', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { ...opts, errors: true, console: ['error'] });
    await tick(10);
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r';
    dispatchEvent(new ErrorEvent('error', { message: `fail for jane.doe@example.com: Bearer abc.def-ghi_jkl and ${jwt}`, error: new Error('x') }));
    console.error('login jane.doe@example.com Authorization: Bearer sk_live_12345', jwt);
    await tick(6000);
    await until(() => count(be, '$console') > 0 && count(be, '$error') > 0);
    const text = JSON.stringify(all(be));
    expect(text).not.toMatch(/jane\.doe|sk_live_12345|abc\.def|eyJhbGci/);
    expect(text).toContain('[email]');
    expect(redactText('mail a@b.fr, a@b.fr')).toBe('mail [email], [email]');
    expect(redactText('no secret here, 5 @ 6')).toBe('no secret here, 5 @ 6');
  });
});

describe('consent banner', () => {
  const args = (over: object = {}, extra: object = {}) => ({ cfg: consentCfg(over)!, current: null, onChoice: () => {}, onClose: () => {}, ...extra });
  const host = () => document.querySelector('[data-pt-consent]');
  const buttons = () => [...(host()?.shadowRoot?.querySelectorAll('button') ?? [])];
  const real = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a choice callback that throws does not leave the banner on screen (it would block the page)', async () => {
    vi.useRealTimers();
    const onClose = vi.fn();
    show(args({}, { onChoice: () => { throw new Error('site code'); }, onClose }));
    expect(() => buttons()[0].click()).not.toThrow();
    for (let i = 0; i < 40 && host(); i++) await real(20);
    expect(host()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('logo_url: https:// or a path of this site; never a protocol-relative URL', () => {
    const logo = (u: string) => { document.body.innerHTML = ''; show(args({ style: { logo_url: u } })); const i = host()?.shadowRoot?.querySelector('img'); return i ? i.getAttribute('src') : null; };
    expect(logo('https://cdn.test/l.png')).toBe('https://cdn.test/l.png');
    expect(logo('/img/l.png')).toBe('/img/l.png');
    for (const bad of ['//evil.test/l.png', '/\\evil.test/l.png', 'http://x.test/l.png', 'data:image/png;base64,AA', 'javascript:alert(1)', '']) expect(logo(bad), bad).toBeNull();
  });

  it('no text for the visitor language: nothing is shown and the caller is told it is closed (it must not think a banner is open)', () => {
    const onClose = vi.fn();
    show(args({ texts: {} }, { onClose }));
    expect(host()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a banner that fails to build leaves the "manage" button where it was, and the banner can be opened again', async () => {
    const broken = consentCfg({ texts: { en: { title: 'T', body: 'B', accept_all: 'A', reject_all: 'R', customize: 'C', save: 'S', manage: 'Manage' } } }); // no "categories": show() throws
    localStorage.setItem('pt_consent', JSON.stringify({ id: 'c', v: 1, t: Date.now(), c: { necessary: true, analytics: true } }));
    mockFetch(baseCfg({ consent: broken }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(1500); // the button waits a second for the site's own link
    await until(() => !!document.querySelector('[data-pt-consent-manage]'));
    const btn = () => document.querySelector('[data-pt-consent-manage]')?.shadowRoot?.querySelector('button');
    expect(btn()).toBeTruthy();
    btn()!.click();
    await tick(100);
    await until(() => !document.querySelector('[data-pt-consent]'));
    await tick(2000);
    expect(btn()).toBeTruthy(); // still there, and:
    btn()!.click(); // not stuck on "banner open"
    await tick(100);
    expect(document.querySelector('[data-pt-consent]')).toBeNull();
  });
});

describe('feature flag reloads', () => {
  const def = (active: boolean): FlagDefinition => ({ key: 'k', active, rollout_percent: 100, groups: [] });
  it('overlapping reloads: the answer of the latest one wins, a slow older one does not overwrite it', async () => {
    const answers: ((v: unknown) => void)[] = [];
    const json = vi.fn((_p: string) => new Promise((r) => { answers.push(r); }));
    const f = createFlags({ json, id: () => 'u', props: () => ({}), load: () => null, save: () => {}, capture: () => {}, key: 'pk', pollMs: 1e9, canPost: () => false, off: () => false });
    f.isEnabled('k'); // starts: reload #1 (pending)
    const second = f.reload(); // reload #2
    answers[1]({ flags: [def(true)] }); // the newer request answers first
    await second;
    expect(f.isEnabled('k')).toBe(true);
    answers[0]({ flags: [def(false)] }); // the older one answers late
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.isEnabled('k')).toBe(true);
  });
});

describe('flags that need the server', () => {
  it('a flag read before the config is loaded is evaluated by the server as soon as the config is there (the first attempt could not ask)', async () => {
    const be = mockFetch(baseCfg());
    const inner = fetch;
    let openConfig!: () => void;
    const gate = new Promise<void>((r) => { openConfig = r; });
    vi.stubGlobal('fetch', async (u: any, i: any) => { if (String(u).includes('/i/v1/config')) await gate; return inner(u, i); }); // the config is slow, the flag definitions are not
    const sdk = await load();
    sdk.init('pk', opts);
    expect(sdk.flags.isEnabled('server-only-flag')).toBe(false); // read at once: the server cannot be asked yet
    await tick(100);
    expect(be.calls.some((c) => new URL(c.url).pathname === '/i/v1/flags')).toBe(false);
    openConfig();
    await tick(100);
    await until(() => be.calls.some((c) => new URL(c.url).pathname === '/i/v1/flags'));
    expect(be.calls.some((c) => new URL(c.url).pathname === '/i/v1/flags')).toBe(true);
  });
});
