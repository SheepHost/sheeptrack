import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { Router, TitleStrategy, provideRouter } from '@angular/router';
import { I18n } from './i18n';
import { Settings } from './settings';
import { AppTitleStrategy } from './title';

@Component({ template: '' })
class Empty {}

describe('AppTitleStrategy', () => {
  async function setup() {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'overview', title: 'nav.overview', component: Empty },
          { path: 'settings', title: 'nav.settings', children: [{ path: 'keys', component: Empty }, { path: 'mcp', title: 'nav.help', component: Empty }] },
          { path: 'plain', component: Empty },
          { path: 'unknown', title: 'no.such.key', component: Empty },
        ]),
        { provide: TitleStrategy, useExisting: AppTitleStrategy },
      ],
    });
    const router = TestBed.inject(Router), i18n = TestBed.inject(I18n), settings = TestBed.inject(Settings), title = TestBed.inject(Title);
    TestBed.inject(TitleStrategy); // built before the first navigation, like the router does
    settings.set({ lang: 'en' });
    await i18n.ready;
    TestBed.tick();
    return { router, i18n, settings, title };
  }

  it('suffixes the translated route title with the app name', async () => {
    const { router, title } = await setup();
    await router.navigateByUrl('/overview');
    expect(title.getTitle()).toBe('Overview · SheepTrack');
  });

  it('a child route inherits its parent title and overrides it when it has its own', async () => {
    const { router, title } = await setup();
    await router.navigateByUrl('/settings/keys');
    expect(title.getTitle()).toBe('Settings · SheepTrack');
    await router.navigateByUrl('/settings/mcp');
    expect(title.getTitle()).toBe('Help · SheepTrack');
  });

  it('falls back to the app name without a title or with an unknown key', async () => {
    const { router, title } = await setup();
    await router.navigateByUrl('/plain');
    expect(title.getTitle()).toBe('SheepTrack');
    await router.navigateByUrl('/unknown');
    expect(title.getTitle()).toBe('SheepTrack');
  });

  it('follows a language switch without a navigation', async () => {
    const { router, i18n, settings, title } = await setup();
    await router.navigateByUrl('/overview');
    expect(title.getTitle()).toBe('Overview · SheepTrack');
    settings.set({ lang: 'fr' });
    TestBed.tick();
    await vi.waitFor(() => { TestBed.tick(); expect(i18n.lang()).toBe('fr'); });
    expect(title.getTitle()).toBe('Aperçu · SheepTrack');
  });
});
