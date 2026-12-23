import { describe, expect, it, vi } from 'vitest';
import type { ConsentContent, ConsentLogRow } from '../../core/api-product';
import { acceptanceStats, contrast, onPrimary, validateContent, withCategory } from './consent.model';
import { EXEMPT_NOTE, REFUSE_MEASUREMENT, fixedDuration, servedText } from './consent.model';
import { addLanguage, editTexts, languageProblems, languagesOf, removeLanguage, toggleCategory, untouchedReady } from './consent.model';

const txt = { title: 't', body: 'b', accept_all: 'a', reject_all: 'r', customize: 'c', save: 's', manage: 'm', categories: {} };
const base = (): ConsentContent => ({
  categories: [{ key: 'necessary', required: true }, { key: 'analytics', required: false }],
  texts: { fr: structuredClone(txt), en: structuredClone(txt) },
  settings: { enabled: true, exempt_analytics: false, respect_gpc: true, validity_days: 180, regions: 'eu', style: {} },
});
const log = (consentId: string, analytics: boolean, replay = false): ConsentLogRow => ({ id: consentId + analytics, consentId, ts: '', policyVersion: 1, source: 'banner', country: 'FR', choices: { necessary: true, analytics, replay } });

describe('consent model', () => {
  it('accepts valid content and flags bad fields like the server', () => {
    expect(validateContent(base())).toEqual({});
    const c = base();
    c.settings.validity_days = 400; c.settings.style = { primary: 'url(x);', font: 'a;b', logo_url: 'javascript:1' }; c.texts['en'].title = ' ';
    expect(Object.keys(validateContent(c)).sort()).toEqual(['style.font', 'style.logo', 'style.primary', 'texts.en.title', 'validity']);
  });
  it('computes contrast and the button text colour', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('red', '#fff')).toBeNull();
    expect(onPrimary('#ffff00')).toBe('#000');
    expect(onPrimary('#007c80')).toBe('#fff');
    expect(onPrimary('#ff8800')).toBe('#000'); // luminance 0.40: black, as the SDK
    expect(onPrimary('')).toBe('#fff');
  });
  it('counts the latest decision per visitor', () => {
    const s = acceptanceStats([log('a', true, true), log('a', false), log('b', true, true), log('c', false)]);
    expect(s.decisions).toBe(3);
    expect([s.acceptAll, s.refuseAll]).toEqual([2, 1]);
    expect(s.categories.find((c) => c.key === 'analytics')).toMatchObject({ accepted: 2, refused: 1 });
  });
  it('counts only the categories the banner version offered', () => {
    const versions = [{ version: 1, publishedAt: '', categories: ['necessary', 'analytics'] }, { version: 2, publishedAt: '', categories: ['necessary', 'analytics', 'replay', 'marketing'] }];
    const v2 = (id: string, choices: Record<string, boolean>): ConsentLogRow => ({ ...log(id, true), policyVersion: 2, choices });
    // Android sends every category, offered or not; optIn(['analytics']) sends only the accepted one.
    const s = acceptanceStats([log('a', true), v2('b', { analytics: true, replay: true, marketing: true, personalization: false }), v2('c', { analytics: true })], versions);
    expect([s.decisions, s.acceptAll, s.refuseAll]).toEqual([3, 2, 0]);
    expect(s.categories).toEqual([
      { key: 'analytics', accepted: 3, refused: 0, rate: 1 }, { key: 'replay', accepted: 1, refused: 1, rate: 0.5 }, { key: 'marketing', accepted: 1, refused: 1, rate: 0.5 },
    ]);
  });
  it('refuses a colour the browser does not know, and a logo over http', () => {
    const at = (style: object) => { const c = base(); c.settings.style = style; return Object.keys(validateContent(c)); };
    expect(at({ primary: '#abc', background: '#aabbccdd', text: 'teal', logo_url: 'https://a.example/l.png' })).toEqual([]);
    expect(at({ primary: '#12345' })).toEqual(['style.primary']);
    expect(at({ logo_url: 'http://a.example/l.png' })).toEqual(['style.logo']);
    vi.stubGlobal('CSS', { supports: (_p: string, v: string) => v !== 'tealish' });
    try { expect(at({ primary: 'tealish' })).toEqual(['style.primary']); expect(at({ primary: 'teal' })).toEqual([]); } finally { vi.unstubAllGlobals(); }
  });
  it('adds and removes optional categories but never necessary', () => {
    const c = withCategory(base(), 'replay', true);
    expect(c.categories.map((x) => x.key)).toEqual(['necessary', 'analytics', 'replay']);
    expect(withCategory(c, 'necessary', false).categories).toHaveLength(3);
    expect(withCategory(c, 'analytics', false).categories.map((x) => x.key)).toEqual(['necessary', 'replay']);
  });
});

describe('servedText and fixedDuration (what the server serves, for the preview)', () => {
  const t = { title: 'T', body: 'Kept {days} days.', accept_all: 'a', reject_all: 'r', customize: 'c', save: 's', manage: 'm', categories: {} };
  it('replaces {days} and adds the exempt note and refusal label only with exempt measurement on', () => {
    expect(servedText(t, 'en', { exempt_analytics: false, validity_days: 90 })).toMatchObject({ body: 'Kept 90 days.', refuse_measurement: undefined });
    const on = servedText(t, 'fr-FR', { exempt_analytics: true, validity_days: 30 });
    expect(on.body).toBe(`Kept 30 days. ${EXEMPT_NOTE['fr']}`);
    expect(on.refuse_measurement).toBe(REFUSE_MEASUREMENT['fr']);
    expect(servedText({ ...t, refuse_measurement: 'Non merci' }, 'sv', { exempt_analytics: true, validity_days: 30 })).toMatchObject({ refuse_measurement: 'Non merci', body: `Kept 30 days. ${EXEMPT_NOTE['en']}` });
    expect(servedText({ ...t, body: `x ${EXEMPT_NOTE['en']}` }, 'en', { exempt_analytics: true, validity_days: 30 }).body).toBe(`x ${EXEMPT_NOTE['en']}`);
  });
  it('flags a body with a fixed duration, not one using {days}', () => {
    expect(fixedDuration('Votre choix est conservé 6 mois.')).toBe(true);
    expect(fixedDuration('Your choice is kept for 6 months.')).toBe(true);
    expect(fixedDuration('Kept {days} days, 6 months max.')).toBe(false);
    expect(fixedDuration('No duration here.')).toBe(false);
    expect(fixedDuration(undefined)).toBe(false);
  });
});

describe('banner languages', () => {
  const full = { title: 'T', body: 'B {days}', accept_all: 'a', reject_all: 'r', customize: 'c', save: 's', manage: 'm', categories: { necessary: { label: 'n', description: 'nd' }, analytics: { label: 'a', description: 'ad' }, replay: { label: 'r', description: 'rd Form fields are masked.' } } };
  const templates = { fr: structuredClone(full), en: structuredClone(full), de: { ...structuredClone(full), title: 'Titel' } };
  const content = (): ConsentContent => ({ ...base(), texts: { fr: structuredClone({ ...full, categories: { necessary: full.categories.necessary, analytics: full.categories.analytics } }), en: structuredClone({ ...full, categories: { necessary: full.categories.necessary, analytics: full.categories.analytics } }) } });

  it('adds a ready-made language, up to date while French and English are the defaults', () => {
    const c = addLanguage(content(), 'de', templates);
    expect(Object.keys(c.texts['de'].categories)).toEqual(['necessary', 'analytics']);
    expect(languageProblems(c)).toEqual([]);
    expect(untouchedReady(c, 'de', templates)).toBe(true);
    expect(languagesOf(c)).toEqual(['fr', 'en', 'de']);
    expect(Object.keys(removeLanguage(c, 'de').texts)).toEqual(['fr', 'en']);
    expect(removeLanguage(c, 'fr')).toBe(c);
  });
  it('flags a ready-made text when French was already rewritten', () => {
    const c = content(); c.texts['fr'].title = 'Autre';
    expect(languageProblems(addLanguage(c, 'de', templates))).toEqual([{ lang: 'de', empty: false, outdated: true }]);
  });
  it('flags the other languages when French or English changes, and clears the flag when they are edited', () => {
    let c = addLanguage(content(), 'de', templates);
    c = editTexts(c, 'en', { title: 'New' });
    expect(languageProblems(c)).toEqual([{ lang: 'de', empty: false, outdated: true }]);
    expect(languageProblems(editTexts(c, 'de', { title: 'Neu' }))).toEqual([]);
  });
  it('pins a language of unknown origin before the first change to French', () => {
    const c = content(); c.texts['sv'] = structuredClone(c.texts['en']);
    expect(languageProblems(c)).toEqual([]);
    expect(languageProblems(editTexts(c, 'fr', { body: 'x' }))).toEqual([{ lang: 'sv', empty: false, outdated: true }]);
  });
  it('reports empty languages and refuses them like the server', () => {
    const c = addLanguage(content(), 'sv', templates);
    expect(languageProblems(c)).toEqual([{ lang: 'sv', empty: true, outdated: false }]);
    expect(validateContent(c)['texts.sv.title']).toBe('text');
  });
  it('gives a new category its ready-made text without flagging anything', () => {
    let c = addLanguage(content(), 'de', templates);
    c = toggleCategory(c, 'replay', true, templates);
    expect(c.texts['de'].categories.replay?.label).toBe('r');
    expect(languageProblems(c)).toEqual([]);
    expect(languageProblems(toggleCategory(c, 'replay', false, templates))).toEqual([]);
  });
  it('previews without "form fields are masked" when masking is off', () => {
    expect(servedText(full, 'en', { exempt_analytics: false, validity_days: 30 }, false).categories.replay?.description).toBe('rd');
  });
});
