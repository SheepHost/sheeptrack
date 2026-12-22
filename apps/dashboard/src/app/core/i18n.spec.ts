import { computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { I18N_LOADERS, I18n } from './i18n';
import { Settings } from './settings';

describe('I18n edge cases', () => {
  it('date() gives "-" on an invalid date instead of throwing a RangeError', () => {
    TestBed.configureTestingModule({});
    const { date } = TestBed.inject(I18n);
    for (const bad of ['nope', '', NaN, new Date('x'), '2026-13-45']) expect(date(bad as never)).toBe('-');
    expect(date('2026-10-25T12:00:00Z')).not.toBe('-');
    expect(date(0)).not.toBe('-');
  });

  it('what was read before the dictionary arrived is rendered again when it does (the language itself does not change)', async () => {
    TestBed.configureTestingModule({});
    TestBed.inject(Settings).set({ lang: 'en' });
    const i18n = TestBed.inject(I18n);
    const label = computed(() => i18n.t('prefs.language'));
    expect(label()).toBe('prefs.language'); // not loaded yet: the key
    await i18n.ready;
    expect(label()).toBe('Language');
  });

  it('falls back to English, and renders again, when the dictionary of the language in use cannot be loaded', async () => {
    const en = await import('../i18n/en.json');
    TestBed.configureTestingModule({ providers: [
      { provide: I18N_LOADERS, useValue: { fr: () => Promise.reject(new Error('chunk failed')), en: () => Promise.resolve(en) } },
    ] });
    TestBed.inject(Settings).set({ lang: 'fr' });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const i18n = TestBed.inject(I18n);
    const label = computed(() => i18n.t('prefs.language')); // what a template reads
    await i18n.ready;
    await vi.waitFor(() => expect(i18n.lang()).toBe('en'));
    expect(label()).toBe('Language');
    spy.mockRestore();
  });
});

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

  it('French percentages take a space before the sign and days are "j"', () => {
    TestBed.configureTestingModule({});
    const settings = TestBed.inject(Settings), before = settings.value().lang;
    try {
      settings.set({ lang: 'fr' });
      const { duration, pct } = TestBed.inject(I18n);
      expect(pct(0.1234)).toBe('12,3\u00a0%');
      expect(duration(400_000)).toBe('4,6 j');
    } finally { settings.set({ lang: before }); }
  });
  it('formats durations and percentages', () => {
    TestBed.configureTestingModule({});
    const { duration, pct } = TestBed.inject(I18n);
    expect(duration(null)).toBe('-');
    expect(duration(30)).toBe('30 s');
    expect(duration(59.6)).toMatch(/^1[.,]0 min$/);
    expect(duration(59.4)).toBe('59 s');
    expect(duration(7200)).toMatch(/^2[.,]0 h$/);
    expect(pct(0.1234)).toMatch(/^(12\.3%|12,3\u00a0%)$/);
    expect(pct(null)).toBe('-');
  });

  describe('recent()', () => {
    const at = (y: number, m: number, d: number, h = 10, min = 9) => new Date(y, m - 1, d, h, min);
    const fmt = () => { TestBed.configureTestingModule({}); return TestBed.inject(I18n); };

    it('says today and yesterday with the time, by calendar day', async () => {
      const i18n = fmt(); await i18n.ready;
      const now = at(2026, 11, 23, 14, 0);
      expect(i18n.recent(at(2026, 11, 23, 10, 9), now)).toMatch(/^(Aujourd’hui|Aujourd'hui|Today), \d/);
      expect(i18n.recent(at(2026, 11, 22, 10, 9), now)).toMatch(/^(Hier|Yesterday), \d/);
    });

    it('treats the minute either side of midnight as different days', async () => {
      const i18n = fmt(); await i18n.ready;
      const now = at(2026, 11, 23, 0, 5);
      expect(i18n.recent(at(2026, 11, 23, 0, 1), now)).toMatch(/^(Aujourd|Today)/);
      expect(i18n.recent(at(2026, 11, 22, 23, 59), now)).toMatch(/^(Hier|Yesterday)/);
    });

    it('keeps the full date from two days back, for the future, and shows "-" for garbage', async () => {
      const i18n = fmt(); await i18n.ready;
      const now = at(2026, 11, 23, 14, 0);
      expect(i18n.recent(at(2026, 11, 21, 10, 9), now)).toBe(i18n.date(at(2026, 11, 21, 10, 9)));
      expect(i18n.recent(at(2026, 11, 24, 10, 9), now)).toBe(i18n.date(at(2026, 11, 24, 10, 9)));
      // Later today is the future too: no "Today" for 15:00 when it is 14:00; one minute earlier is still relative.
      expect(i18n.recent(at(2026, 11, 23, 15, 0), now)).toBe(i18n.date(at(2026, 11, 23, 15, 0)));
      expect(i18n.recent(at(2026, 11, 23, 14, 0), now)).toMatch(/^(Aujourd|Today)/);
      expect(i18n.recent(at(2026, 11, 23, 13, 59), now)).toMatch(/^(Aujourd|Today)/);
      expect(i18n.recent('not a date', now)).toBe('-');
    });

    it('refreshes a cached label when the calendar day changes (midnight, and the tab waking up)', async () => {
      const i18n = fmt(); await i18n.ready;
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date(2026, 10, 23, 23, 59, 30));
        const event = new Date(2026, 10, 23, 10, 0);
        const label = computed(() => i18n.recent(event)); // cached, like a table's rows
        expect(label()).toMatch(/^(Aujourd|Today)/);
        vi.advanceTimersByTime(60_000); // past midnight
        expect(label()).toMatch(/^(Hier|Yesterday)/);
        // Timers freeze with a hidden tab: coming back bumps the clock without waiting for one.
        vi.setSystemTime(new Date(2026, 10, 25, 9, 0));
        document.dispatchEvent(new Event('visibilitychange'));
        expect(label()).toBe(i18n.date(event));
      } finally { vi.useRealTimers(); }
    });

    it('survives the daylight-saving changes (23 h and 25 h calendar days) in every time zone', async () => {
      const i18n = fmt(); await i18n.ready;
      // EU and US, spring forward and fall back. Whatever zone the machine is in, at least one pair is a real DST day there.
      const pairs: [Date, Date][] = [
        [new Date(2026, 2, 29, 8, 0), new Date(2026, 2, 30, 8, 0)], [new Date(2026, 9, 25, 8, 0), new Date(2026, 9, 26, 8, 0)],
        [new Date(2026, 2, 8, 8, 0), new Date(2026, 2, 9, 8, 0)], [new Date(2026, 10, 1, 8, 0), new Date(2026, 10, 2, 8, 0)],
        [new Date(2026, 2, 29, 23, 30), new Date(2026, 2, 30, 0, 30)], [new Date(2026, 10, 1, 23, 30), new Date(2026, 10, 2, 0, 30)],
      ];
      for (const [before, now] of pairs) expect(i18n.recent(before, now), `${before.toString()} -> ${now.toString()}`).toMatch(/^(Hier|Yesterday)/);
    });
  });
});
