import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, defaultContent, normalizeContent } from './consent.lib.js';

test('default content is valid and CNIL-balanced (reject as visible as accept)', () => {
  const d = defaultContent();
  const n = normalizeContent(d);
  assert.deepEqual(n.settings, d.settings);
  for (const lang of ['fr', 'en']) assert.ok(n.texts[lang].reject_all && n.texts[lang].accept_all);
  assert.equal(n.categories.find((c) => c.key === 'necessary')?.required, true);
});

test('normalizeContent rejects missing languages, unsafe CSS and over-long validity', () => {
  const d = defaultContent();
  assert.throws(() => normalizeContent({ ...d, texts: { fr: d.texts.fr } }), /texts\.en/);
  assert.throws(() => normalizeContent({ ...d, settings: { style: { primary: 'red; background:url(//evil)' } } }), /CSS color/);
  assert.throws(() => normalizeContent({ ...d, settings: { validity_days: 800 } }), /validity_days/);
  assert.throws(() => normalizeContent({ ...d, settings: { style: { logo_url: 'javascript:alert(1)' } } }), /logo_url/);
  assert.throws(() => normalizeContent({ ...d, categories: [{ key: 'analytics', required: false }] }), /necessary/);
  assert.equal(normalizeContent({ ...d, categories: [{ key: 'necessary', required: false }] }).categories[0].required, true);
});

test('csvCell quotes and neutralizes formulas', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell(null), '');
});
