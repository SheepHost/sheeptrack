import { describe, expect, it } from 'vitest';
import type { ConsentContent, ConsentLogRow } from '../../core/api-product';
import { acceptanceStats, contrast, onPrimary, validateContent, withCategory } from './consent.model';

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
    expect(onPrimary('#004d40')).toBe('#fff');
  });
  it('counts the latest decision per visitor', () => {
    const s = acceptanceStats([log('a', true, true), log('a', false), log('b', true, true), log('c', false)]);
    expect(s.decisions).toBe(3);
    expect([s.acceptAll, s.refuseAll]).toEqual([0, 1]); // absent categories count as refused
    expect(s.categories.find((c) => c.key === 'analytics')).toMatchObject({ accepted: 2, refused: 1 });
  });
  it('adds and removes optional categories but never necessary', () => {
    const c = withCategory(base(), 'replay', true);
    expect(c.categories.map((x) => x.key)).toEqual(['necessary', 'analytics', 'replay']);
    expect(withCategory(c, 'necessary', false).categories).toHaveLength(3);
    expect(withCategory(c, 'analytics', false).categories.map((x) => x.key)).toEqual(['necessary', 'replay']);
  });
});
