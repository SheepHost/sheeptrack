import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, defaultContent, mergeSettings, normalizeContent } from './consent.lib.js';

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

test('normalizeContent: only colours a browser knows, and an https logo', () => {
  const d = defaultContent();
  const style = (st: object, stored?: object) => normalizeContent({ ...d, settings: { style: st } }, stored).settings.style;
  for (const c of ['#abc', '#abcd', '#aabbcc', '#aabbccdd', 'rgb(1, 2, 3)', 'Teal', 'rebeccapurple', 'transparent']) assert.equal(style({ primary: c }).primary, c);
  for (const c of ['#12345', '#1234567', 'tealish', 'zzz', '']) assert.throws(() => style({ background: c }), /CSS color/, c);
  assert.throws(() => style({ logo_url: 'http://a.example/l.png' }), /https/);
  assert.equal(style({ logo_url: 'https://a.example/l.png' }).logo_url, 'https://a.example/l.png');
});

test('normalizeContent: a style saved under looser rules stays accepted as long as it does not change', () => {
  const d = defaultContent();
  const old = { primary: '#12345', logo_url: 'http://a.example/l.png' };
  assert.deepEqual(normalizeContent({ ...d, settings: { enabled: false, style: old } }, old).settings.style, old);
  assert.throws(() => normalizeContent({ ...d, settings: { style: { ...old, logo_url: 'http://b.example/l.png' } } }, old), /https/);
  assert.throws(() => normalizeContent({ ...d, settings: { style: { ...old, primary: '#1234567' } } }, old), /CSS color/);
});

test('csvCell quotes and neutralizes formulas', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell(null), '');
});

test('mergeSettings: a partial update keeps every field that was not sent (validity_days, regions, style, respect_gpc)', () => {
  const d = defaultContent();
  const current = { ...d.settings, validity_days: 90, regions: 'always', respect_gpc: false, style: { primary: '#123456', position: 'center' } };
  const merged = normalizeContent({ ...d, settings: mergeSettings(current, { enabled: false }) }).settings;
  assert.deepEqual(merged, { ...current, enabled: false });
  assert.equal(merged.validity_days, 90, 'the validity of the consent must not silently go back to 180');
});

test('mergeSettings: empty, null and absent patches change nothing; unknown fields are dropped; sent fields are still validated', () => {
  const d = defaultContent();
  const current = { ...d.settings, validity_days: 365 };
  for (const patch of [{}, undefined, null, { validity_days: null }]) {
    assert.deepEqual(normalizeContent({ ...d, settings: mergeSettings(current, patch) }).settings, current);
  }
  const withUnknown = normalizeContent({ ...d, settings: mergeSettings(current, { evil: true, enabled: false }) }).settings;
  assert.equal('evil' in withUnknown, false);
  assert.equal(withUnknown.enabled, false);
  assert.throws(() => normalizeContent({ ...d, settings: mergeSettings(current, { validity_days: 9999 }) }), /validity_days/);
  assert.deepEqual(normalizeContent({ ...d, settings: mergeSettings(current, { style: {} }) }).settings.style, {}, 'a sent style replaces the style');
});
