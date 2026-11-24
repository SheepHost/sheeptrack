import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { CONTENT } from './content';
import { GUIDE_SLUGS } from './guide.model';
import { HelpIndexPage } from './help-index.page';

describe('HelpIndexPage', () => {
  it('lists every guide by category, then filters them with the search box', async () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(HelpIndexPage);
    const el: HTMLElement = f.nativeElement;
    f.detectChanges();
    // The guides are lazy chunks loaded all at once: vi.waitFor's default 1 s is too short on a loaded machine (this test failed 1 run in 3).
    await vi.waitFor(() => { f.detectChanges(); expect(el.querySelectorAll('a.card')).toHaveLength(GUIDE_SLUGS.length); }, { timeout: 15_000 });
    expect(el.querySelectorAll('section h2')).toHaveLength(7);

    const input = el.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = 'zzzz-no-such-word';
    input.dispatchEvent(new Event('input'));
    f.detectChanges();
    expect(el.querySelectorAll('a.card')).toHaveLength(0);
    expect(el.querySelector('[role=status]')?.textContent).toMatch(/0/);
  });

  // These two render the REAL template (no overrideComponent): the banner and the error state are template + i18n + st-help-partial together.
  it('says so when some guides could not be loaded (banner with its own text and retry), without hiding the others, and the retry heals it', async () => {
    const savedFr = { ...CONTENT.fr }, savedEn = { ...CONTENT.en };
    try {
      CONTENT.fr.concepts = () => Promise.reject(new Error('chunk failed'));
      CONTENT.en.concepts = () => Promise.reject(new Error('chunk failed'));
      TestBed.configureTestingModule({ providers: [provideRouter([])] });
      const i18n = TestBed.inject(I18n);
      await i18n.ready;
      const f = TestBed.createComponent(HelpIndexPage);
      const el: HTMLElement = f.nativeElement;
      f.detectChanges();
      await vi.waitFor(() => { f.detectChanges(); expect(el.querySelectorAll('a.card')).toHaveLength(GUIDE_SLUGS.length - 1); }, { timeout: 15_000 });
      const banner = el.querySelector('.partial[role=alert]')!;
      expect(banner.querySelector('span')?.textContent).toBe(i18n.t('help.partial', { n: 1 }));
      expect(i18n.t('help.partial', { n: 1 })).toMatch(/1/); // the count really is interpolated
      const retry = banner.querySelector('button')!;
      expect(retry.textContent?.trim()).toBe(i18n.t('ana.retry'));

      // The chunk is back: the retry in the banner reloads the guides and the banner goes away.
      Object.assign(CONTENT.fr, savedFr); Object.assign(CONTENT.en, savedEn);
      retry.click();
      await vi.waitFor(() => { f.detectChanges(); expect(el.querySelectorAll('a.card')).toHaveLength(GUIDE_SLUGS.length); }, { timeout: 15_000 });
      expect(el.querySelector('.partial')).toBeNull();
    } finally { Object.assign(CONTENT.fr, savedFr); Object.assign(CONTENT.en, savedEn); }
  });

  it('shows the error state, not an empty list, when no guide could be loaded; its Retry button loads them again', async () => {
    const savedFr = { ...CONTENT.fr }, savedEn = { ...CONTENT.en };
    try {
      for (const s of GUIDE_SLUGS) { CONTENT.fr[s] = () => Promise.reject(new Error('offline')); CONTENT.en[s] = () => Promise.reject(new Error('offline')); }
      TestBed.configureTestingModule({ providers: [provideRouter([])] });
      const i18n = TestBed.inject(I18n);
      await i18n.ready;
      const f = TestBed.createComponent(HelpIndexPage);
      const el: HTMLElement = f.nativeElement;
      f.detectChanges();
      await vi.waitFor(() => { f.detectChanges(); expect(el.textContent).toContain(i18n.t('help.loadError')); }, { timeout: 15_000 });
      expect(el.querySelectorAll('a.card')).toHaveLength(0);
      expect(el.querySelector('.partial')).toBeNull();
      const retry = [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === i18n.t('ana.retry'));
      expect(retry, 'the Retry button of the error state').toBeDefined();

      Object.assign(CONTENT.fr, savedFr); Object.assign(CONTENT.en, savedEn);
      retry!.click();
      await vi.waitFor(() => { f.detectChanges(); expect(el.querySelectorAll('a.card')).toHaveLength(GUIDE_SLUGS.length); }, { timeout: 15_000 });
      expect(el.textContent).not.toContain(i18n.t('help.loadError'));
    } finally { Object.assign(CONTENT.fr, savedFr); Object.assign(CONTENT.en, savedEn); }
  });
});
