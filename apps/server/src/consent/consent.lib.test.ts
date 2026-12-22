import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_TEXTS, EXEMPT_NOTE, csvCell, defaultContent, mergeSettings, normalizeContent, readyTexts, servedTexts } from './consent.lib.js';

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

test('servedTexts: {days} replaced by the validity, exempt note and refusal label only with exempt measurement on', () => {
  const plain = servedTexts(DEFAULT_TEXTS, { exempt_analytics: false, validity_days: 90 }) as Record<string, { body: string; refuse_measurement?: string }>;
  assert.match(plain.fr.body, /conservé 90 jours/);
  assert.match(plain.en.body, /kept for 90 days/);
  assert.ok(!plain.fr.body.includes(EXEMPT_NOTE.fr));
  // the label stays in the stored defaults, but the SDK only shows it with exempt measurement on (cfg.exempt_analytics)
  const on = servedTexts(DEFAULT_TEXTS, { exempt_analytics: true, validity_days: 180 }) as typeof plain;
  assert.ok(on.fr.body.endsWith(EXEMPT_NOTE.fr) && on.en.body.endsWith(EXEMPT_NOTE.en));
  assert.match(on.fr.body, /conservé 180 jours/);
  assert.equal(on.fr.refuse_measurement, 'Refuser aussi la mesure d’audience');
  // a banner saved before the field existed gets a default label; another language gets the English note and label
  const old = servedTexts({ sv: { title: 'T', body: 'Sparas i 6 månader.' }, fr: { title: 'T', body: 'Texte.', refuse_measurement: '  ' } }, { exempt_analytics: true }) as typeof plain;
  assert.equal(old.sv.body, `Sparas i 6 månader. ${EXEMPT_NOTE.en}`);
  assert.equal(old.sv.refuse_measurement, DEFAULT_TEXTS.en.refuse_measurement);
  assert.equal(old.fr.refuse_measurement, DEFAULT_TEXTS.fr.refuse_measurement);
  // the note is never added twice (a site owner may have pasted it already); malformed input passes through
  const twice = servedTexts({ en: { body: `Hi. ${EXEMPT_NOTE.en}` } }, { exempt_analytics: true }) as typeof plain;
  assert.equal(twice.en.body, `Hi. ${EXEMPT_NOTE.en}`);
  assert.deepEqual(servedTexts(null, {}), {});
  assert.deepEqual(servedTexts({ en: 'x' }, { exempt_analytics: true }), { en: 'x' });
});

test('servedTexts: the "form fields are masked" sentence goes when the project records form fields', () => {
  const desc = (masked: boolean, lang: string) => ((servedTexts(DEFAULT_TEXTS, {}, masked) as Record<string, { categories: { replay: { description: string } } }>)[lang]).categories.replay.description;
  assert.match(desc(true, 'fr'), /Les champs de saisie sont masqués\.$/);
  assert.ok(!desc(false, 'fr').includes('masqués') && desc(false, 'fr').endsWith('améliorer le site.'));
  assert.ok(!desc(false, 'en').includes('masked') && desc(false, 'en').endsWith('improve the site.'));
  assert.equal(DEFAULT_TEXTS.fr.categories.replay?.description.includes('masqués'), true, 'the stored texts are not changed');
});

test('normalizeContent keeps an optional refuse_measurement label and checks its length', () => {
  const d = defaultContent();
  assert.equal(normalizeContent(d).texts.fr.refuse_measurement, DEFAULT_TEXTS.fr.refuse_measurement);
  const t = structuredClone(d); delete (t.texts.fr as { refuse_measurement?: string }).refuse_measurement;
  assert.equal(normalizeContent(t).texts.fr.refuse_measurement, undefined);
  t.texts.fr.refuse_measurement = 'x'.repeat(201);
  assert.throws(() => normalizeContent(t));
});

test('ready-made languages: valid, same shape as French, with a note and a maskable sentence each', () => {
  const texts = readyTexts();
  assert.deepEqual(Object.keys(texts).sort(), ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt']);
  normalizeContent({ ...defaultContent(), texts });
  for (const [lang, t] of Object.entries(texts)) {
    assert.ok(t.body.includes('{days}') && t.body.includes(t.manage), lang);
    assert.deepEqual(Object.keys(t.categories), Object.keys(texts.fr.categories), lang);
    assert.ok(EXEMPT_NOTE[lang], lang);
    const served = servedTexts(texts, { exempt_analytics: true }, false)[lang] as { body: string; categories: { replay: { description: string } } };
    assert.ok(served.body.endsWith(EXEMPT_NOTE[lang]), lang);
    assert.ok(served.categories.replay.description.length < t.categories.replay!.description.length, `${lang}: masking sentence not removed`);
  }
});

test('ready-made languages: the dashboard preview mirrors the sentences the server adds and removes', () => {
  const dashboard = readFileSync(new URL('../../../dashboard/src/app/features/consent/consent.model.ts', import.meta.url), 'utf8');
  for (const s of Object.values(EXEMPT_NOTE)) assert.ok(dashboard.includes(s), s);
  for (const [lang, t] of Object.entries(readyTexts())) assert.ok(dashboard.includes(t.refuse_measurement!), lang);
});

test('normalizeContent: regional codes, the 20-language limit, based_on kept and never served', () => {
  const c = defaultContent();
  c.texts['pt-BR'] = { ...structuredClone(c.texts.en), based_on: 'abc123' };
  c.texts.sv = { ...structuredClone(c.texts.en), based_on: 'not a fingerprint!' };
  const out = normalizeContent(c);
  assert.equal(out.texts['pt-BR'].based_on, 'abc123');
  assert.equal(out.texts.sv.based_on, undefined);
  assert.ok(!('based_on' in (servedTexts(out.texts, {})['pt-BR'] as object)));
  const many = (n: number) => ({ ...defaultContent(), texts: Object.fromEntries(['fr', 'en', ...'abcdefghijklmnopqrstuvwxy'].slice(0, n).map((l) => [l.length === 1 ? `a${l}` : l, c.texts.en])) });
  assert.equal(Object.keys(normalizeContent(many(20)).texts).length, 20);
  assert.throws(() => normalizeContent(many(21)), /at most 20 languages/);
});
