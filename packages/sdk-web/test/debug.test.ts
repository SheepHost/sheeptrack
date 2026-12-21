import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg, isolateListeners, lazyLoad, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

isolateListeners();
beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); document.body.innerHTML = '<button id="go" class="btn">Secret label</button>'; });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const click = (el: Element, x = 10, y = 10) => {
  const e = new MouseEvent('click', { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(e, 'isTrusted', { value: true });
  el.dispatchEvent(e);
};

it('network URLs lose the identifiers and tokens of their path, not the words', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  (globalThis as any).fetch = new Proxy((globalThis as any).fetch, { apply: (t, th, a: any[]) => (String(a[0]).includes('/api/') ? Promise.resolve(new Response('x')) : Reflect.apply(t, th, a)) });
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, errors: false, console: false });
  await tick(10);
  const urls = [
    '/api/users/42/orders', '/api/users/550e8400-e29b-41d4-a716-446655440000', '/api/files/5f1d7f3e9b1c2a0012345678', // number, uuid, ObjectId
    '/api/reset/Zk3Pq9xT2mLw', '/api/invite/eyJhbGciOi.eyJzdWIi.sig', '/api/users/jane.doe%40mail.test/profile', '/api/users/jane@mail.test',
    '/api/keys/sk_live_abcdefghijklmnopqrstuv', '/api/v2/user-settings/profile', '/api/orders?id=7',
  ];
  for (const u of urls) await fetch('https://app.test' + u);
  await tick(6000);
  const got = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$network').map((e: any) => new URL(e.props.url).pathname + new URL(e.props.url).search);
  expect(got).toEqual([
    '/api/users/:id/orders', '/api/users/:id', '/api/files/:id', '/api/reset/:id', '/api/invite/:id', '/api/users/:id/profile', '/api/users/:id',
    '/api/keys/:id', '/api/v2/user-settings/profile', '/api/orders?id=7',
  ]);
});

it('captures errors, network (no body/headers), clicks without text, rage and dead clicks', async () => {
  const be = mockFetch(baseCfg());
  const app = vi.fn(async () => new Response('x', { status: 404 }));
  const sdk = await load();
  // the app's own fetch must be installed before init so the SDK wraps it
  (globalThis as any).fetch = new Proxy((globalThis as any).fetch, { apply: (t, th, a: any[]) => (String(a[0]).includes('/api/') ? app() : Reflect.apply(t, th, a)) });
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: ['error'] });
  await tick(10);

  dispatchEvent(new ErrorEvent('error', { message: 'boom 42', error: Object.assign(new TypeError('boom 42'), { stack: 'TypeError: boom 42\n at f (a.js:1:2)' }) }));
  await fetch('https://app.test/api/users/12345?token=S&p=1', { method: 'POST', body: 'password=hunter2', headers: { authorization: 'Bearer X' } });
  console.error('bad thing');
  const b = document.getElementById('go')!;
  b.setAttribute('data-pt-event', 'cta');
  click(b); click(b); click(b);
  await tick(1100);
  await tick(5000);

  const evs = be.events().flatMap((c) => c.body.batch);
  const by = (n: string) => evs.filter((e: any) => e.event === n);
  expect(by('$error')[0].props).toMatchObject({ type: 'TypeError', message: 'boom 42' });
  expect(by('$error')[0].props.fingerprint).toMatch(/^[0-9a-f]+$/);
  const net = by('$network')[0].props;
  expect(net).toMatchObject({ method: 'POST', status: 404, url: 'https://app.test/api/users/:id?p=1' });
  expect(JSON.stringify(evs)).not.toMatch(/hunter2|Bearer|Secret label|token=S/);
  expect(by('$console')[0].props).toMatchObject({ level: 'error', message: 'bad thing' });
  expect(by('$autocapture')[0].props).toMatchObject({ selector: 'button#go', x: 10, y: 10, pt_event: 'cta' });
  expect(by('cta')).toHaveLength(3);
  expect(by('$rageclick')).toHaveLength(1);
  expect(by('$deadclick').length).toBeGreaterThan(0);
});

it('a click followed by a DOM mutation is not a dead click', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, errors: false, network: false, console: false });
  await tick(10);
  const b = document.getElementById('go')!;
  b.addEventListener('click', () => document.body.append(document.createElement('div')));
  click(b);
  await tick(6100);
  expect(be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$deadclick')).toHaveLength(0);
});

it('an error is still sent, without a fingerprint, when the fingerprint file cannot be loaded', async () => {
  vi.doMock('../src/fingerprint.js', () => { throw new Error('blocked'); });
  try {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, network: false, console: false });
    await tick(10);
    dispatchEvent(new ErrorEvent('error', { message: 'boom', error: new TypeError('boom') }));
    await lazyLoad();
    await tick(6000);
    const e = be.events().flatMap((c) => c.body.batch).find((x: any) => x.event === '$error');
    expect(e.props).toMatchObject({ type: 'TypeError', message: 'boom' });
    expect(e.props.fingerprint).toBeUndefined();
  } finally { vi.doUnmock('../src/fingerprint.js'); }
});

it('an error within 1 s of a click yields one $errorclick (position + fingerprint, no text); a late error does not', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, network: false, console: false });
  await tick(10);
  const b = document.getElementById('go')!;
  const boom = (m: string) => dispatchEvent(new ErrorEvent('error', { message: m, error: new TypeError(m) }));
  click(b, 12, 34);
  await tick(300);
  boom('first'); boom('second');
  await lazyLoad();
  click(b);
  await tick(1500);
  boom('too late');
  await lazyLoad();
  await tick(5000);
  const evs = be.events().flatMap((c) => c.body.batch);
  const ec = evs.filter((e: any) => e.event === '$errorclick');
  // earlier tests' SDK instances stay attached to window: each session must hold exactly one
  const per = (n: string) => Object.values(Object.groupBy(evs.filter((e: any) => e.event === n), (e: any) => e.session_id)).map((g: any) => g.length);
  expect(per('$errorclick').every((n) => n === 1)).toBe(true);
  expect(ec[0].props).toMatchObject({ selector: 'button#go', x: 12, y: 34, type: 'TypeError' });
  expect(ec[0].props.fingerprint).toBe(evs.find((e: any) => e.event === '$error').props.fingerprint);
  expect(JSON.stringify(ec)).not.toMatch(/Secret label|first/);
});

it('strips sensitive params from error filename/message/stack and applies remote ignore_url_params to network URLs', async () => {
  const cfg = baseCfg();
  cfg.replay.mask.ignore_url_params = ['foo'];
  const be = mockFetch(cfg);
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: false });
  await tick(10);
  dispatchEvent(new ErrorEvent('error', {
    filename: 'https://x.test/a.js?token=S1', message: 'Uncaught Error: fail at https://u:PW9@x.test/p?email=a@b.c&k=1:3:4',
    error: Object.assign(new Error('fail at https://u:PW9@x.test/p?email=a@b.c&k=1:3:4'), { stack: 'Error: e\n at f (https://x.test/a.js?token=S2:10:5)' }),
  }));
  dispatchEvent(new ErrorEvent('error', { message: 'Uncaught Error: rel (/cb?Token=ZZ9&x=1) and /y;sid=QQ7 abs https://x.test/z?token=AT1&p=1;sid=SM2 enc https://x.test/e?a=1%3Bsid%3DEN3 pct /r?token=ab%2BPC4%2Fx:9 (/s?sid=x:1:2:3PL5)', error: new Error('rel (/cb?Token=ZZ9&x=1) and /y;sid=QQ7 abs https://x.test/z?token=AT1&p=1;sid=SM2 enc https://x.test/e?a=1%3Bsid%3DEN3 pct /r?token=ab%2BPC4%2Fx:9 (/s?sid=x:1:2:3PL5)') }));
  await fetch('https://app.test/api?foo=1&p=1');
  await tick(6000);
  const evs = be.events().flatMap((c) => c.body.batch);
  expect(JSON.stringify(evs.filter((e: any) => e.event === '$error'))).not.toMatch(/ZZ9|QQ7|AT1|SM2|EN3|PC4|PL5/); // relative, parenthesised, upper-case
  const err = evs.find((e: any) => e.event === '$error').props;
  expect(JSON.stringify(err)).not.toMatch(/S1|S2|a@b\.c/);
  expect(JSON.stringify(err)).not.toContain('PW9'); // userinfo stripped from absolute URLs
  expect(err.stack).toContain('https://x.test/a.js:10:5)'); // absolute: param dropped, line:col kept
  expect(err.message).toContain('https://x.test/p?k=1:3:4');
  expect(evs.find((e: any) => e.event === '$network').props.url).toBe('https://app.test/api?p=1');
});

it('takes the console levels from the project config when init does not set them, and records response sizes', async () => {
  const cfg = baseCfg();
  cfg.replay.console = ['info'];
  const be = mockFetch(cfg);
  const sdk = await load();
  (globalThis as any).fetch = new Proxy((globalThis as any).fetch, { apply: (t, th, a: any[]) => (String(a[0]).includes('/sized') ? Promise.resolve(new Response('abcd', { headers: { 'content-length': '4' } })) : Reflect.apply(t, th, a)) });
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, errors: false });
  await tick(10);
  console.info('remote-info');
  console.warn('default-warn'); // the project says info only
  await fetch('https://app.test/sized');
  await tick(6000);
  const evs = be.events().flatMap((c) => c.body.batch);
  const msgs = evs.filter((e: any) => e.event === '$console').map((e: any) => e.props.message);
  expect(msgs).toContain('remote-info');
  expect(msgs).not.toContain('default-warn');
  expect(evs.find((e: any) => e.event === '$network' && e.props.url.includes('/sized')).props.size).toBe(4);
});

it('without the init option, captures no console message before the project policy is known (project turned it off)', async () => {
  const cfg = baseCfg();
  cfg.replay.console = false;
  const be = mockFetch(cfg);
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, errors: false, network: false });
  console.warn('early-warn'); // the config request is still pending
  console.error('early-error');
  await tick(10);
  console.error('late-error'); // policy known: off
  sdk.track('mark');
  await tick(6000);
  const evs = be.events().flatMap((c) => c.body.batch);
  const me = evs.find((e: any) => e.event === 'mark').distinct_id; // instances of earlier tests still wrap the console
  expect(evs.filter((e: any) => e.event === '$console' && e.distinct_id === me)).toEqual([]);
});

it('XHR: a reused request reports each response once, for its own URL; Content-Length 0 is a known size', async () => {
  class FakeXHR extends EventTarget {
    status = 0;
    open(_m: string, _u: string) {}
    send() { setTimeout(() => { this.status = 200; this.dispatchEvent(new Event('loadend')); }, 1); }
    getResponseHeader(h: string) { return h === 'content-length' ? '0' : null; }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, errors: false, console: false, autocapture: false });
  await tick(10);
  const x = new XMLHttpRequest();
  x.open('GET', 'https://app.test/a'); x.send();
  await tick(5);
  x.open('GET', 'https://app.test/b'); x.send();
  await tick(6000);
  const net = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$network').map((e: any) => [e.props.url, e.props.size]);
  expect(net).toEqual([['https://app.test/a', 0], ['https://app.test/b', 0]]);
});

it('console messages and signed URLs: sensitive query parameters never leave', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: ['error'] });
  await tick(10);
  console.error('upload failed', 'https://bucket.s3.test/a.png?X-Amz-Signature=SIG1&X-Amz-Security-Token=TOK1&X-Amz-Credential=CRED1&v=2', 'retry https://api.test/x?token=SECRET1');
  await tick(1100);
  await tick(5000);
  const all = JSON.stringify(be.events().flatMap((c) => c.body.batch));
  expect(all).toMatch(/upload failed/);
  expect(all).not.toMatch(/SIG1|TOK1|CRED1|SECRET1/);
  expect(all).toMatch(/v=2/);
});

it('relative and scheme-less signed URLs (X-Amz-*, X-Goog-*) are masked in $console and $error too, other parameters kept', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: ['error'] });
  await tick(10);
  console.error('put /upload?X-Amz-Signature=SIG2&X-Amz-Security-Token=TOK2&part=3 and //bucket/o?X-Goog-Signature=SIG3&v=7 and (/g?x-goog-credential=CRED4&k=1)');
  dispatchEvent(new ErrorEvent('error', { message: 'Uncaught Error: fail /up?x-amz-algorithm=ALG5&ok=1', error: Object.assign(new Error('fail /up?x-amz-algorithm=ALG5&ok=1'), { stack: 'Error: e\n at f (//cdn.test/o?X-Goog-Expires=EXP6:10:5)' }) }));
  await tick(1100);
  await tick(5000);
  const evs = be.events().flatMap((c) => c.body.batch);
  const all = JSON.stringify(evs);
  expect(all).not.toMatch(/SIG2|TOK2|SIG3|CRED4|ALG5|EXP6/);
  expect(evs.find((e: any) => e.event === '$console').props.message).toContain('/upload?X-Amz-Signature=[redacted]&X-Amz-Security-Token=[redacted]&part=3');
  expect(all).toContain('v=7');
  expect(evs.find((e: any) => e.event === '$error').props.message).toContain('/up?x-amz-algorithm=[redacted]&ok=1');
});

it('an uncaught error keeps its own message, without the "Uncaught TypeError:" some browsers add: one bug, one fingerprint in every browser', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false, console: false });
  await tick(10);
  const stack = 'TypeError: x is null\n at pay (https://x.test/a.js:1:2)';
  const fire = (message: string, error?: unknown) => dispatchEvent(new ErrorEvent('error', { message, error }));
  fire('Uncaught TypeError: x is null', Object.assign(new TypeError('x is null'), { stack })); // Chrome
  fire('TypeError: x is null', Object.assign(new TypeError('x is null'), { stack })); // Safari, Firefox
  fire('Uncaught plain text', 'plain text'); // throw 'plain text'
  fire('Uncaught Error', new Error('')); // throw new Error()
  fire('Script error.'); // another origin: no error object
  dispatchEvent(new Event('error')); // a page's own event, without a message
  await lazyLoad(); // the fingerprint code loads on the first error
  await tick(6000);
  const errs = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$error').map((e: any) => e.props);
  expect(errs.map((e) => e.message)).toEqual(['x is null', 'x is null', 'plain text', 'Error', 'Script error.', '']);
  expect(errs[0].fingerprint).toBe(errs[1].fingerprint);
});
