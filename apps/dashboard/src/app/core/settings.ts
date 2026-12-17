import { Injectable, computed, signal } from '@angular/core';
import { store } from './storage';

export type Lang = 'fr' | 'en';
export type Theme = 'system' | 'light' | 'dark';
/** 'system' follows the OS; 'reduce' / 'full' are explicit user choices that win over the OS. */
export type Pref = 'system' | 'reduce' | 'full';
export interface UserSettings { theme: Theme; motion: Pref; transparency: Pref; lang: Lang }

const KEY = 'st.settings';
const THEMES: readonly Theme[] = ['system', 'light', 'dark'];
const PREFS: readonly Pref[] = ['system', 'reduce', 'full'];

function load(): UserSettings {
  let saved: Partial<UserSettings> = {};
  try {
    const parsed: unknown = JSON.parse(store.get(KEY) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed as Partial<UserSettings>;
  } catch { /* corrupted: use defaults */ }
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
  const lang = pick<Lang>(saved.lang, ['fr', 'en'], typeof navigator !== 'undefined' && navigator.language?.startsWith('fr') ? 'fr' : 'en');
  return { theme: pick(saved.theme, THEMES, 'system'), motion: pick(saved.motion, PREFS, 'system'), transparency: pick(saved.transparency, PREFS, 'system'), lang };
}

/** User preferences. Explicit values are mirrored on <html> data-* attributes, which tokens.css/motion.css read. */
@Injectable({ providedIn: 'root' })
export class Settings {
  readonly value = signal<UserSettings>(load());
  private readonly mql = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  private readonly systemReduce = signal(this.mql?.matches ?? false);
  /** True when animations must be replaced by short fades (setting first, then OS). */
  readonly reducedMotion = computed(() => {
    const m = this.value().motion;
    return m === 'system' ? this.systemReduce() : m === 'reduce';
  });

  constructor() {
    this.mql?.addEventListener('change', (e) => this.systemReduce.set(e.matches));
    this.apply();
  }

  set(patch: Partial<UserSettings>): void {
    this.value.update((v) => ({ ...v, ...patch }));
    store.set(KEY, JSON.stringify(this.value()));
    this.apply();
  }

  private apply(): void {
    const { theme, motion, transparency, lang } = this.value();
    const d = document.documentElement;
    const put = (k: string, v: string) => (v === 'system' ? delete d.dataset[k] : (d.dataset[k] = v));
    put('theme', theme); put('motion', motion); put('transparency', transparency);
    d.lang = lang;
    // Browser bar colour: index.html ships one meta per colour scheme; a forced theme paints both with its own colour.
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
      const scheme = theme === 'system' ? (m.media.includes('dark') ? 'dark' : 'light') : theme;
      m.content = scheme === 'dark' ? '#000000' : '#ffffff';
    });
  }
}
