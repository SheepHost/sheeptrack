import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AuthApi } from './api';
import { Auth } from './auth';
import { LanguageSync } from './language-sync';
import { Settings } from './settings';

const me = (language: 'fr' | 'en' | null | undefined) => ({ user: { id: 'u1', email: 'a@b.c', language }, organizations: [], currentOrganizationId: null, tenancyMode: 'multi' as const });
const settle = async () => { for (let i = 0; i < 4; i++) { TestBed.tick(); await new Promise((r) => setTimeout(r)); } };

describe('LanguageSync', () => {
  beforeEach(() => localStorage.removeItem('st.settings'));

  async function run(server: 'fr' | 'en' | null | undefined, local: 'fr' | 'en', put = () => of({ language: local })) {
    const setLanguage = vi.fn(put);
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: { setLanguage } }] });
    TestBed.inject(Settings).set({ lang: local });
    TestBed.inject(LanguageSync);
    TestBed.inject(Auth).setMe(me(server));
    await settle();
    return { setLanguage, auth: TestBed.inject(Auth), settings: TestBed.inject(Settings) };
  }

  it('sends the language when the server holds none', async () => {
    const { setLanguage, auth } = await run(null, 'fr');
    expect(setLanguage).toHaveBeenCalledExactlyOnceWith('fr');
    expect(auth.language()).toBe('fr');
  });
  it('saving the language leaves the user object alone, so the workspace does not load its lists again', async () => {
    const { auth } = await run(null, 'fr');
    const before = auth.user();
    auth.setLanguage('en');
    expect(auth.user()).toBe(before);
    expect(auth.language()).toBe('en');
  });
  it('after saving one language, going back to the one the server first held is sent again', async () => {
    const { setLanguage, settings } = await run('en', 'fr');
    settings.set({ lang: 'en' });
    await settle();
    expect(setLanguage.mock.calls).toEqual([['fr'], ['en']]);
  });
  it('sends it when the server holds another one', async () => expect((await run('en', 'fr')).setLanguage).toHaveBeenCalledWith('fr'));
  it('sends nothing when both agree', async () => expect((await run('fr', 'fr')).setLanguage).not.toHaveBeenCalled());
  it('an older server that does not know the field is told once', async () => expect((await run(undefined, 'en')).setLanguage).toHaveBeenCalledTimes(1));
  it('sends the new language when the person changes it', async () => {
    const { setLanguage, settings } = await run('fr', 'fr');
    settings.set({ lang: 'en' });
    await settle();
    expect(setLanguage).toHaveBeenCalledExactlyOnceWith('en');
  });
  it('a refused call is not retried in a loop, and the next change tries again', async () => {
    const { setLanguage, settings } = await run(null, 'fr', () => throwError(() => new Error('403')));
    await settle();
    expect(setLanguage).toHaveBeenCalledTimes(1);
    settings.set({ lang: 'en' });
    await settle();
    expect(setLanguage).toHaveBeenCalledTimes(2);
  });
  it('sends nothing while signed out', async () => {
    const setLanguage = vi.fn(() => of({ language: 'fr' as const }));
    TestBed.configureTestingModule({ providers: [{ provide: AuthApi, useValue: { setLanguage } }] });
    TestBed.inject(LanguageSync);
    TestBed.inject(Auth).setMe(null);
    await settle();
    expect(setLanguage).not.toHaveBeenCalled();
  });
});
