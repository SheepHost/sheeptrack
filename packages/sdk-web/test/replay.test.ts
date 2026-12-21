// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';
import { cleanSrcset, scrubEvent, start } from '../src/replay.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const SECRETS = ['hunter2-P@ss', 'jane.doe@example.com', '4111111111111111', 'tok_live_SECRET', 'SSN-123-45-6789', 'private note'];

it('SEC-02: no sensitive value appears in recorded chunks', async () => {
  document.body.innerHTML = `
    <form action="/login?token=tok_live_SECRET&page=2">
      <input type="password" value="hunter2-P@ss">
      <input type="email" value="jane.doe@example.com">
      <input type="text" name="card" autocomplete="cc-number" value="4111111111111111">
      <input type="hidden" name="csrf_token" value="tok_live_SECRET">
      <textarea>private note</textarea>
      <select><option selected>SSN-123-45-6789</option></select>
    </form>
    <p data-pt-mask>SSN-123-45-6789</p><div data-pt-block>jane.doe@example.com</div>
    <a href="/next?email=jane.doe@example.com&ok=1">go</a><div contenteditable><p>private note</p></div>`;
  const chunks: string[] = [];
  const h = start({
    cfg: baseCfg().replay, dropParams: ['token', 'email'], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
    nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s, _n, b) => { chunks.push(typeof b === 'string' ? b : await b.text()); return 202; }, beacon: (_s, _n, j) => { chunks.push(j as string); return true; }, // no stream() here: gzip fails, bodies go as plain-text Blobs
  });
  // typing after the snapshot goes through the incremental input event
  const pw = document.querySelector<HTMLInputElement>('input[type=password]')!;
  pw.value = 'hunter2-P@ss'; pw.dispatchEvent(new Event('input', { bubbles: true }));
  document.body.insertAdjacentHTML('beforeend', '<input type="email" value="jane.doe@example.com">');
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  expect(chunks.length).toBeGreaterThan(0);
  expect(JSON.parse(chunks[0])).toMatchObject({ distinct_id: 'anon_1', consent: { categories: { replay: true } } });
  for (const s of SECRETS) expect(all, s).not.toContain(s);
  expect(all).toContain('/next?ok=1'); // URL params are cleaned, the rest is kept
});

const ctxFor = (chunks: string[], beacons: string[] = []) => ({
  cfg: baseCfg().replay, dropParams: ['token'], sessionId: () => 's1', distinctId: () => 'anon_1', consent: () => ({ categories: { replay: true } }),
  nextSeq: (() => { let n = 0; return () => n++; })(), post: async (_s: string, _n: number, b: string | Blob) => { chunks.push(typeof b === 'string' ? b : await b.text()); return 202; } /* no gzip here: a plain-text Blob */, beacon: (_s: string, _n: number, j: string) => { beacons.push(j); return true; },
});

it('cleans the page href of Meta events', async () => {
  history.replaceState(null, '', '/p?token=PAGE_SECRET&a=1');
  document.body.innerHTML = '<p>hi</p>';
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  expect(chunks.join('')).not.toContain('PAGE_SECRET');
  expect(chunks.join('')).toContain('/p?a=1');
});

it('an SVG <use> keeps the id it points to; any other fragment is dropped, whatever holds it', () => {
  const node = (tagName: string, href: string) => ({ tagName, attributes: { href } as Record<string, string>, childNodes: [] });
  const use = node('use', '#icon-cart'), route = node('a', '#/reset?token=SECRET'), callback = node('a', '#access_token=SECRET'), jwt = node('a', '#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVP'), page = node('a', '/p#frag');
  scrubEvent({ type: 2, data: { node: { childNodes: [use, route, callback, jwt, page] } } }, []);
  expect(use.attributes.href).toBe('#icon-cart');
  const href = (u: string) => new URL(u, location.href).href;
  for (const n of [route, callback, jwt]) expect(n.attributes.href).toBe(href('').replace(/#.*$/, ''));
  expect(page.attributes.href).toBe(href('/p'));
});

it('stop() (consent withdrawn) sends nothing, pause() flushes', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const chunks: string[] = [], beacons: string[] = [];
  const h = start(ctxFor(chunks, beacons));
  h.stop();
  h.beacon();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(chunks).toEqual([]);
  expect(beacons).toEqual([]);
  const c2: string[] = [];
  start(ctxFor(c2)).pause();
  await vi.advanceTimersByTimeAsync(10);
  expect(c2.length).toBe(1);
});

it('a refused beacon keeps the chunk; the chunk being POSTed is neither beaconed nor double-removed', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const posted: number[] = [], beaconed: number[] = [];
  let release!: () => void, accept = false;
  const h = start({
    ...ctxFor([]),
    post: async (_s, n) => { posted.push(n); if (n === 0) await new Promise<void>((r) => { release = r; }); return 202; },
    beacon: (_s, n) => { if (accept) beaconed.push(n); return accept; },
  });
  await vi.advanceTimersByTimeAsync(5000); // chunk 0 (full snapshot) in flight
  document.body.insertAdjacentHTML('beforeend', '<p>a</p>');
  await vi.advanceTimersByTimeAsync(10);
  h.beacon(); // chunk 1 cut, beacon refused (too big): kept
  expect(beaconed).toEqual([]);
  accept = true;
  document.body.insertAdjacentHTML('beforeend', '<p>b</p>');
  await vi.advanceTimersByTimeAsync(10);
  h.beacon(); // 1 and 2 accepted, 0 (in flight) left alone
  expect(beaconed).toEqual([1, 2]);
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect(posted).toEqual([0]); // nothing left to POST: 1 and 2 went by beacon, 0 by POST
});

it('srcset: each candidate made absolute and cleaned, descriptors kept', () => {
  const o = location.origin;
  expect(cleanSrcset('/a-640.webp 640w, https://cdn.example.com/b.webp?token=x&w=2 960w', ['token']))
    .toBe(`${o}/a-640.webp 640w, https://cdn.example.com/b.webp?w=2 960w`);
  // comma without a space between candidates: the second one is still cleaned
  expect(cleanSrcset('/a.webp 1x,/b.webp?token=x 2x,/c.webp?token=y', ['token'])).toBe(`${o}/a.webp 1x, ${o}/b.webp 2x, ${o}/c.webp`);
  expect(cleanSrcset('data:image/png;base64,AAA 1x', ['token'])).toBe('data:image/png;base64,AAA 1x');
});

it('lazy-load attributes are cleaned like src / srcset: data-src, and every candidate of data-srcset (a second candidate with a token leaked)', async () => {
  document.body.innerHTML = `<img data-src="/lazy.png?token=SECRET_A&w=1" data-srcset="a.jpg?v=1 1x, b.jpg?token=SECRET_B 2x,/c.jpg?token=SECRET_C 3x" srcset="d.jpg?token=SECRET_D 1x, e.jpg?token=SECRET_E 2x" src="data:image/gif;base64,R0lGOD">`;
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  expect(all).toContain('lazy.png?w=1');
  expect(all).toContain('a.jpg?v=1 1x');
  expect(all).toContain('b.jpg 2x');
  expect(all).not.toMatch(/SECRET_[A-E]/);
});

/** A recorder whose POST answers `statuses` in turn (then 202), with one DOM change per flush so each flush cuts a new chunk. */
async function pumpWith(statuses: number[]) {
  document.body.innerHTML = '<p>hi</p>';
  const posted: number[] = [], answers = [...statuses];
  const h = start({ ...ctxFor([]), post: async (_s, n) => { posted.push(n); return answers.shift() ?? 202; } });
  await vi.advanceTimersByTimeAsync(5000); // chunk 0: the full snapshot
  document.body.insertAdjacentHTML('beforeend', '<p>a</p>');
  await vi.advanceTimersByTimeAsync(5000); // chunk 1
  document.body.insertAdjacentHTML('beforeend', '<p>b</p>');
  await vi.advanceTimersByTimeAsync(5000); // chunk 2
  h.stop();
  return posted;
}

it.each([0, 429, 500, 503])('a chunk the server could not take (status %i) stays queued and is retried first, so the sequence has no hole', async (st) => {
  expect(await pumpWith([st])).toEqual([0, 0, 1, 2]);
});

it.each([400, 413, 404])('a chunk the server refuses for good (status %i) is dropped: it would be refused again, and must not block the next ones', async (st) => {
  expect(await pumpWith([st])).toEqual([0, 1, 2]);
});

it('403 (consent refused server-side) stops the recorder: nothing more is sent', async () => {
  expect(await pumpWith([403])).toEqual([0]);
});

it('offline for a long time: the queue is bounded, and what is dropped is the newest chunk, never the head being retried (no hole at the start)', async () => {
  document.body.innerHTML = '<p>hi</p>';
  const attempts: number[] = [], delivered: number[] = [];
  let offline = true;
  const h = start({ ...ctxFor([]), post: async (_s, n) => { attempts.push(n); if (offline) return 0; delivered.push(n); return 202; }, beacon: () => false });
  await vi.advanceTimersByTimeAsync(5000);
  for (let i = 0; i < 25; i++) { // 26 chunks cut while offline: more than MAX_PENDING (20)
    document.body.insertAdjacentHTML('beforeend', `<p>${i}</p>`);
    await vi.advanceTimersByTimeAsync(10);
    h.beacon();
  }
  expect(new Set(attempts)).toEqual(new Set([0])); // only ever the head is tried
  offline = false;
  document.body.insertAdjacentHTML('beforeend', '<p>back</p>');
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  expect(delivered[0]).toBe(0); // the head survived
  expect(delivered).toEqual([...Array(delivered.length).keys()]); // contiguous from 0: the player can read it all
  expect(delivered.length).toBe(20); // exactly MAX_PENDING chunks were kept
});

it('pre-signed URL parameters (X-Amz-*, X-Goog-*) never reach a recorded chunk: src, href, every srcset / data-srcset candidate, the page URL', async () => {
  history.replaceState(null, '', '/p?X-Amz-Signature=SIG_PAGE&a=1');
  document.body.innerHTML = `<img src="https://b.s3.test/a.png?X-Amz-Signature=SIG_SRC&X-Amz-Credential=CRED_SRC&v=2">
    <a href="/file?x-goog-signature=SIG_HREF&ok=1">f</a>
    <img data-srcset="a.jpg?v=1 1x, https://c.test/b.jpg?X-Goog-Signature=SIG_DS 2x" srcset="d.jpg?X-Amz-Security-Token=TOK_SS 1x, e.jpg?w=2 2x">`;
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  await vi.advanceTimersByTimeAsync(5000);
  h.stop();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  expect(all).toContain('a.png?v=2'); // other parameters are kept
  expect(all).toContain('/file?ok=1');
  expect(all).toContain('a.jpg?v=1 1x');
  expect(all).not.toMatch(/SIG_|CRED_SRC|TOK_SS/);
  history.replaceState(null, '', '/');
});

it('mailto: / tel: / sms: links are reduced to their scheme, and an e-mail address or a JWT in any other attribute is masked', async () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r';
  document.body.innerHTML = `
    <a href="mailto:jane.doe@example.com?subject=hi">mail</a><a href="tel:+33612345678">tel</a><a href="SMS:+33612345678?body=x">sms</a>
    <img src="/a.png" alt="photo of jane.doe@example.com" title="${jwt}"><div data-user="jane.doe@example.com" aria-label="plain label">x</div>`;
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  document.body.insertAdjacentHTML('beforeend', '<span data-late="late.user@example.com"></span>'); // a mutation: another path through scrub()
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  for (const s of ['jane.doe', 'late.user', '33612345678', 'eyJhbGci', 'subject=hi']) expect(all, s).not.toContain(s);
  expect(all).toContain('mailto:*');
  expect(all).toContain('tel:*');
  expect(all).toContain('sms:*');
  expect(all).toContain('plain label'); // what is not sensitive is kept
});

it('#79: an inlined stylesheet (_cssText) keeps asset names like bg@2x.png; real addresses in it and in other attributes are masked', async () => {
  const css = '.box{display:flex;background:url(/_nuxt/bg@2x.Dk3j.png)}';
  document.head.innerHTML = `<style>${css}</style>`; // full snapshot path
  document.body.innerHTML = '<div class="box">x</div>';
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  const late = document.createElement('style'); // mutation path
  late.textContent = '.late{content:"contact@example.com"}';
  late.setAttribute('data-owner', 'jane.doe@example.com');
  document.head.appendChild(late);
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  expect(all).toContain('bg@2x.Dk3j.png');
  expect(all).toContain('"_cssText":".late { content: \\"[email]\\"; }"'); // the address goes, the rule stays
  expect(all).not.toMatch(/"_cssText":"[^"]*contact@example\.com/);
  expect(all).not.toContain('jane.doe');
  document.head.innerHTML = '';
});

it('#79: a late <link> stylesheet keeps its _cssText in the attribute mutation rrweb emits once it loads', () => {
  const drop: string[] = [];
  const css = '.box{display:flex;background:url(/_nuxt/bg@2x.Dk3j.png)}';
  const ev = { type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 7, attributes: { _cssText: css, crossorigin: '', 'data-x': 'a.b@example.com' } }] } };
  scrubEvent(ev, drop);
  expect(ev.data.attributes[0].attributes).toEqual({ _cssText: css, crossorigin: '', 'data-x': '********' });
});

it('#79: in an inlined stylesheet, a JWT and addresses are replaced in place; asset names and the other rules stay', () => {
  const css = '.u{background:url(/avatar?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVP)}.m:after{content:"jane.doe@example.com"}'
    + '@font-face{src:url(/f/Inter@3.woff2)}.l{background:url(/logo@2x.png?v=3) no-repeat}';
  const ev = { type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 7, attributes: { _cssText: css } }] } };
  scrubEvent(ev, []);
  expect(ev.data.attributes[0].attributes._cssText).toBe(
    '.u{background:url(/avatar?t=[jwt])}.m:after{content:"[email]"}@font-face{src:url(/f/Inter@3.woff2)}.l{background:url(/logo@2x.png?v=3) no-repeat}');
});

it('#79: a stylesheet over 1000 characters is not scanned (bounded, like other attributes)', () => {
  const css = `.a{content:"x@example.com"}${' '.repeat(1000)}`;
  const ev = { type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 7, attributes: { _cssText: css } }] } };
  scrubEvent(ev, []);
  expect(ev.data.attributes[0].attributes._cssText).toBe(css);
});

it('an <input> button keeps its label (snapshot, mutation, change of value); typed values and an address in a label do not', async () => {
  document.body.innerHTML = `<form><input type="submit" value="Pay now"><input type="BUTTON" value="Go back"><input type="reset" value="Start over">
    <input type="submit" value="Continue as jane.doe@example.com"><input type="text" value="typed secret"><input value="no type"></form>`;
  const chunks: string[] = [];
  const h = start(ctxFor(chunks));
  document.body.insertAdjacentHTML('beforeend', '<input type="submit" value="Added later"><input type="text" value="late secret">');
  document.querySelector('input')!.setAttribute('value', 'Paying');
  document.querySelector('[type=text]')!.setAttribute('value', 'changed secret');
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  for (const s of ['Pay now', 'Go back', 'Start over', 'Added later', 'Paying']) expect(all, s).toContain(s);
  for (const s of ['jane.doe', 'typed secret', 'no type', 'late secret', 'changed secret']) expect(all, s).not.toContain(s);
});

it('the label of an <input> button is masked where the page masks its text: data-pt-mask, the project\'s selector, a shadow root in it, changes and added nodes', async () => {
  document.body.innerHTML = `<form><input type="submit" value="PLAIN one"></form>
    <div data-pt-mask><input type="submit" id="m" value="HIDE snapshot"><div id="host"></div></div>
    <div class="private"><p><input type="button" id="s" value="HIDE selector"></p></div><input type="reset" data-pt-mask value="HIDE itself"><p class="rr-mask"><input type="submit" value="HIDE rr"></p>
    <input type="submit" id="p" value="PLAIN two">`;
  document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = '<input type="submit" value="HIDE shadow">';
  const chunks: string[] = [];
  const base = ctxFor(chunks);
  const h = start({ ...base, cfg: { ...base.cfg, mask: { ...base.cfg.mask, text_selector: '.private' } } });
  document.querySelector('[data-pt-mask]')!.insertAdjacentHTML('beforeend', '<input type="submit" value="HIDE added">');
  document.querySelector('.private')!.insertAdjacentHTML('beforeend', '<b><input type="reset" value="HIDE nested"></b>');
  document.body.insertAdjacentHTML('beforeend', '<input type="submit" value="PLAIN added">');
  document.getElementById('m')!.setAttribute('value', 'HIDE attribute');
  document.getElementById('s')!.setAttribute('value', 'HIDE attribute too');
  document.getElementById('p')!.setAttribute('value', 'PLAIN attribute');
  await vi.advanceTimersByTimeAsync(10);
  (document.getElementById('m') as HTMLInputElement).value = 'HIDE property';
  (document.getElementById('p') as HTMLInputElement).value = 'PLAIN property';
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  const all = chunks.join('');
  for (const s of ['PLAIN one', 'PLAIN two', 'PLAIN added', 'PLAIN attribute', 'PLAIN property']) expect(all, s).toContain(s);
  expect(all).not.toContain('HIDE');
});

it('a button whose node is not known is masked', () => {
  const button = () => ({ tagName: 'input', id: 987654, attributes: { type: 'submit', value: 'Pay now' }, childNodes: [] });
  const ev = { type: 3, data: { source: 0, adds: [{ node: button() }], attributes: [{ id: 987654, attributes: { value: 'Pay now' } }] } };
  scrubEvent(ev, []);
  expect(JSON.stringify(ev)).not.toContain('Pay now');
  const input = (id: number) => scrubEvent({ type: 3, data: { source: 5, id, text: 'some text' } }, []).data.text;
  expect(input(-1)).toBe('********');
  expect(input(987654)).toBe('some text'); // from a cross-origin iframe, which has scrubbed it already
});

it('an inline style keeps its rules and asset names; addresses and JWTs in it are replaced in place, in a snapshot and in changes', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dBjftJeZ4CVP';
  const css = `width:40px;background:url(/logo@2x.png);--u:"jane.doe@example.com";mask:url(/a?t=${jwt});cursor:url(/u/jane.doe@example.com.png)`;
  const clean = 'width:40px;background:url(/logo@2x.png);--u:"[email]";mask:url(/a?t=[jwt]);cursor:url(/u/[email])';
  const el = { tagName: 'div', attributes: { style: css }, childNodes: [] };
  scrubEvent({ type: 2, data: { node: { childNodes: [el] } } }, []);
  expect(el.attributes.style).toBe(clean);
  const ev = { type: 3, data: { source: 0, adds: [], attributes: [{ id: 1, attributes: { style: css } }, { id: 2, attributes: { style: { color: 'red', gap: false, background: 'url(/u/jane.doe@example.com)', mask: [`url(/a?t=${jwt})`, 'important'] } } }] } };
  scrubEvent(ev, []);
  expect(ev.data.attributes.map((a) => a.attributes.style)).toEqual([clean, { color: 'red', gap: false, background: 'url(/u/[email])', mask: ['url(/a?t=[jwt])', 'important'] }]);
});

it('a very long attribute (base64, inline style) is not scanned: recording stays fast', async () => {
  document.body.innerHTML = `<div data-blob="${'a'.repeat(200_000)}">x</div>`;
  const chunks: string[] = [];
  const t0 = Date.now();
  const h = start(ctxFor(chunks));
  await vi.advanceTimersByTimeAsync(5000);
  h.pause();
  await vi.advanceTimersByTimeAsync(10);
  expect(Date.now() - t0).toBeLessThan(3000);
  expect(chunks.join('')).toContain('aaaaaaaa');
});
