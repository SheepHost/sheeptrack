import { TestBed } from '@angular/core/testing';
import { Settings } from './settings';

describe('Settings load', () => {
  afterEach(() => localStorage.removeItem('st.settings'));
  const load = (raw: string | null) => {
    if (raw === null) localStorage.removeItem('st.settings'); else localStorage.setItem('st.settings', raw);
    TestBed.resetTestingModule();
    return TestBed.inject(Settings).value();
  };

  it('keeps valid saved values', () => {
    expect(load(JSON.stringify({ theme: 'dark', motion: 'reduce', transparency: 'full', lang: 'fr' }))).toEqual({ theme: 'dark', motion: 'reduce', transparency: 'full', lang: 'fr' });
  });

  it('replaces every unknown value with its default (they are mirrored on <html> data-*)', () => {
    const v = load(JSON.stringify({ theme: 'neon', motion: 'fast', transparency: 3, lang: 'de' }));
    expect(v.theme).toBe('system'); expect(v.motion).toBe('system'); expect(v.transparency).toBe('system');
    expect(['fr', 'en']).toContain(v.lang);
  });

  it('rejects values of the wrong kind and values valid for another field', () => {
    const v = load(JSON.stringify({ theme: { x: 1 }, motion: 'dark', transparency: ['reduce'] }));
    expect(v).toMatchObject({ theme: 'system', motion: 'system', transparency: 'system' });
    expect(document.documentElement.dataset['theme']).toBeUndefined();
  });

  it.each(['null', '[]', '"x"', '42', '{bad json', ''])('a stored %j falls back to defaults', (raw) => {
    expect(load(raw)).toMatchObject({ theme: 'system', motion: 'system', transparency: 'system' });
  });

  it('no stored value gives defaults', () => {
    expect(load(null)).toMatchObject({ theme: 'system', motion: 'system', transparency: 'system' });
  });
});
