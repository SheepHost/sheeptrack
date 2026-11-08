import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { I18n } from './i18n';
import { Settings } from './settings';

describe('I18n', () => {
  it('serves the active dictionary once ready, and switches language only after loading the new one', async () => {
    TestBed.configureTestingModule({});
    const i18n = TestBed.inject(I18n);
    const settings = TestBed.inject(Settings);
    await i18n.ready;
    const labels = { fr: 'Langue', en: 'Language' } as const;
    expect(i18n.t('prefs.language')).toBe(labels[i18n.lang()]);

    const target = i18n.lang() === 'fr' ? 'en' : 'fr';
    settings.set({ lang: target });
    TestBed.flushEffects();
    await vi.waitFor(() => expect(i18n.lang()).toBe(target));
    expect(i18n.t('prefs.language')).toBe(labels[target]);
  });

  it('formats durations and percentages', () => {
    TestBed.configureTestingModule({});
    const { duration, pct } = TestBed.inject(I18n);
    expect(duration(null)).toBe('-');
    expect(duration(30)).toBe('30 s');
    expect(duration(7200)).toMatch(/^2[.,]0 h$/);
    expect(pct(0.1234)).toMatch(/^12[.,]3%$/);
    expect(pct(null)).toBe('-');
  });
});
