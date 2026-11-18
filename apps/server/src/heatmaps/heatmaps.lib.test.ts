import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heatPathRegex, showTarget, snapshotCandidates } from './heatmaps.lib.js';

// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- test helper; heatPathRegex escapes everything but * through globToRegex
const m = (pattern: string, path: string) => new RegExp(heatPathRegex(pattern)).test(path);

test('heatmap pattern: full URL, query, hash and trailing slash all match the stored path', () => {
  for (const p of ['/pricing', '/pricing/', 'https://shop.example.com/pricing', 'https://shop.example.com/pricing/?utm_source=x#plans', '/pricing?a=1', ' /pricing ']) {
    assert.ok(m(p, '/pricing'), `${p} -> /pricing`);
    assert.ok(m(p, '/pricing/'), `${p} -> /pricing/`);
  }
  assert.ok(!m('/pricing', '/pricing-old'));
  assert.ok(!m('/pricing', '/pricing/annual'));
  assert.ok(m('https://shop.example.com', '/') && m('/', '/') && !m('/', '/a'));
  assert.ok(m('/products/*', '/products/wool/') && !m('/products/*', '/products/wool/x'));
  assert.ok(m('/docs/**', '/docs/a/b'));
  assert.ok(m('/docs/**', '/docs') && m('/docs/**', '/docs/'), 'the base of a subtree glob, with or without slash');
  assert.ok(!m('/docs/**', '/docs-old') && !m('/docs/**', '/docs-old/a'));
  assert.ok(m('Checkout', 'Checkout') && !m('Checkout', '/Checkout'), 'mobile screen names stay as they are');
});

const chunks = (...starts: number[]) => starts.map((t, seq) => ({ seq: seq * 2, firstTs: new Date(t) }));

test('snapshot candidates: chunks before the page view, then the ones recorded during it (lazy recorder on a landing page)', () => {
  // landing page: the $pageview (t=1000) is sent before the recorder starts (first chunk at 1700)
  assert.deepEqual(snapshotCandidates(chunks(1700, 6000, 12000), 1000, null), [0, 1, 2]);
  assert.deepEqual(snapshotCandidates(chunks(1700, 6000, 12000), 1000, 7000), [0, 1], 'not past the next page view');
  // SPA: page viewed at 13000, its snapshot may be in an older chunk
  assert.deepEqual(snapshotCandidates(chunks(0, 6000, 12000, 18000), 13000, 20000), [2, 1, 0, 3]);
});

test('snapshot show target: after the page view and the snapshot, before the next page view, with the chunk that holds it', () => {
  const c = chunks(1700, 6000, 12000);
  assert.deepEqual(showTarget(c, 0, 1750, 1000, null), { showSeq: 0, showAt: 2750 });
  assert.deepEqual(showTarget(c, 0, 1750, 5500, null), { showSeq: 2, showAt: 6500 }, 'SPA page view after the snapshot: load up to the chunk holding it');
  assert.deepEqual(showTarget(c, 0, 1750, 1000, 2000), { showSeq: 0, showAt: 1999 }, 'clamped before the next page view');
  assert.deepEqual(showTarget(c, 0, 1750, 1000, 1500), { showSeq: 0, showAt: 1750 }, 'never before the snapshot');
});
