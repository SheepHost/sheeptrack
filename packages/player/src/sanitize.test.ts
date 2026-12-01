import { expect, it } from 'vitest';
import { MAX_DEPTH, absolutize, sanitizeEvents } from './sanitize.js';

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
