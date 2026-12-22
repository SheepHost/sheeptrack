import { expect, it } from 'vitest';
import { MAX_DEPTH, absolutize, sanitizeEvents } from './sanitize.js';
import indexHtml from '../index.html?raw';
import sandboxE2e from '../e2e/sandbox.mjs?raw';
import readme from '../README.md?raw';
import serverApp from '../../../apps/server/src/app.ts?raw';

it('resolves relative src/srcset (older SDKs) against the recorded page, keeps absolute and data: URLs', () => {
  const a: Record<string, unknown> = {
    src: '/images/a.webp', href: 'https://cdn.example.com/x.css', poster: 'data:image/png;base64,AAA',
    srcset: '/images/a-640.webp%20640w,%20https://www.markapage.fr/images/a-960.webp%20960w',
  };
  absolutize(a, 'https://www.markapage.fr/admin');
  expect(a).toEqual({
    src: 'https://www.markapage.fr/images/a.webp', href: 'https://cdn.example.com/x.css', poster: 'data:image/png;base64,AAA',
    srcset: 'https://www.markapage.fr/images/a-640.webp 640w, https://www.markapage.fr/images/a-960.webp 960w',
  });
});

it('keeps a reference to an id of the document itself (SVG <use>, gradients): resolved, the icon would be looked for on another page', () => {
  const a: Record<string, unknown> = { href: '#cart', 'xlink:href': '#cart', src: '/a.png' };
  absolutize(a, 'https://shop.example/p');
  expect(a).toEqual({ href: '#cart', 'xlink:href': '#cart', src: 'https://shop.example/a.png' });
});

it('#79: a recorded <link> loses crossorigin and integrity (the player origin fails CORS); other elements keep them', () => {
  const link = { type: 2, id: 2, tagName: 'link', attributes: { rel: 'stylesheet', href: '/_nuxt/a.css', crossorigin: '', integrity: 'sha384-x' }, childNodes: [] };
  const img = { type: 2, id: 3, tagName: 'img', attributes: { src: '/a.png', crossorigin: 'anonymous', integrity: 'sha384-y' }, childNodes: [] };
  const script = { type: 2, id: 5, tagName: 'script', attributes: { src: 'https://cdn.example/a.js', integrity: 'sha384-z', crossorigin: '' }, childNodes: [] };
  const added = { type: 2, id: 4, tagName: 'LINK', attributes: { rel: 'stylesheet', href: 'https://cdn.example/b.css', crossorigin: 'use-credentials' }, childNodes: [] };
  sanitizeEvents([
    { type: 2, data: { node: { type: 0, id: 1, childNodes: [link, img, script] } } },
    { type: 3, data: { source: 0, adds: [{ parentId: 1, node: added }], attributes: [] } },
  ], 'https://site.example/page');
  expect(link.attributes).toEqual({ rel: 'stylesheet', href: 'https://site.example/_nuxt/a.css' });
  expect(img.attributes).toEqual({ src: 'https://site.example/a.png', crossorigin: 'anonymous', integrity: 'sha384-y' });
  expect(script.attributes).toEqual({ src: 'https://cdn.example/a.js', integrity: 'sha384-z', crossorigin: '' });
  expect(added.attributes).toEqual({ rel: 'stylesheet', href: 'https://cdn.example/b.css' });
});

it('#79: every copy of the player CSP is the same policy, and it lets the replay load stylesheets from the recorded site', () => {
  const policy = (s: string) => /default-src 'none'; script-src 'self';[^"`]*?frame-src 'self'/.exec(s)?.[0];
  const meta = policy(indexHtml);
  expect(meta).toContain("style-src 'self' 'unsafe-inline' http: https:;");
  for (const [name, text] of Object.entries({ sandboxE2e, readme, serverApp })) expect(policy(text), name).toBe(meta);
});

it('drops resource hints, meta refresh and ping from recorded data (snapshot and attribute changes)', () => {
  const link = (rel: string) => ({ type: 2, id: 2, tagName: 'link', attributes: { rel, href: 'https://t.example/x' }, childNodes: [] });
  const [pre, dns, pf, ss, ico] = [link('preconnect'), link('DNS-Prefetch'), link('stylesheet preload'), link('stylesheet'), link('icon')];
  const meta = { type: 2, id: 9, tagName: 'meta', attributes: { 'http-equiv': 'refresh', content: '0; url=https://t.example/' }, childNodes: [] };
  const metaPlain = { type: 2, id: 10, tagName: 'meta', attributes: { name: 'description', content: 'about url=x' }, childNodes: [] };
  const a = { type: 2, id: 11, tagName: 'a', attributes: { href: '/x', ping: 'https://t.example/p' }, childNodes: [] };
  const change: Record<string, unknown> = { rel: 'prefetch', content: '5;URL=https://t.example/' };
  sanitizeEvents([
    { type: 2, data: { node: { type: 0, id: 1, childNodes: [pre, dns, pf, ss, ico, meta, metaPlain, a] } } },
    { type: 3, data: { source: 0, adds: [], attributes: [{ id: 2, attributes: change }] } },
  ], 'https://site.example/');
  for (const l of [pre, dns, pf]) expect(l.attributes.rel).toBeUndefined();
  expect(ss.attributes.rel).toBe('stylesheet');
  expect(ico.attributes.rel).toBe('icon');
  expect(meta.attributes).toEqual({});
  expect(metaPlain.attributes).toEqual({ name: 'description', content: 'about url=x' });
  expect(a.attributes).toEqual({ href: 'https://site.example/x' });
  expect(change).toEqual({});
});

it('the player CSP forbids base elements and form posts', () => {
  expect(indexHtml).toContain("base-uri 'none'; form-action 'none'");
});

/** A chain of `depth` nested nodes, built without recursion; each carries an onclick, and the last one is returned too. */
const chain = (depth: number) => {
  const root: any = { tagName: 'div', attributes: { onclick: 'x()' }, childNodes: [] };
  let cur = root;
  for (let i = 1; i < depth; i++) { const n = { tagName: 'div', attributes: { onclick: 'x()' }, childNodes: [] }; cur.childNodes.push(n); cur = n; }
  return { root, last: cur };
};
const nth = (root: any, i: number) => { let c = root; for (let k = 0; k < i; k++) c = c.childNodes[0]; return c; };

it('a hostile snapshot nested 100 000 levels deep does not overflow the stack, and nothing past the limit is passed on unsanitised', () => {
  const { root } = chain(100_000);
  expect(() => sanitizeEvents([{ type: 2, data: { node: root } }])).not.toThrow();
  expect(nth(root, MAX_DEPTH).attributes.onclick).toBeUndefined(); // the last level that is cleaned
  expect(nth(root, MAX_DEPTH).childNodes).toEqual([]); // cut: its children were never cleaned
});

it('depth limit edges: a chain of exactly MAX_DEPTH + 1 levels is kept whole and cleaned, one more level is cut', () => {
  const ok = chain(MAX_DEPTH + 1);
  sanitizeEvents([{ type: 2, data: { node: ok.root } }]);
  expect(ok.last.attributes.onclick).toBeUndefined();
  expect(nth(ok.root, MAX_DEPTH)).toBe(ok.last);
  const over = chain(MAX_DEPTH + 2);
  sanitizeEvents([{ type: 2, data: { node: over.root } }]);
  expect(nth(over.root, MAX_DEPTH).childNodes).toEqual([]);
  expect(over.last.attributes.onclick).toBe('x()'); // detached from the tree: never reaches rrweb
});
