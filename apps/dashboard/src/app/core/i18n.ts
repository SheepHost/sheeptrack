import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { Lang, Settings } from './settings';

type Dict = Record<string, string>;

// Dictionaries are lazy chunks, kept out of the initial bundle. The active one is awaited at startup (`ready`, see app.config.ts).
const loaders: Record<Lang, () => Promise<{ default: Dict }>> = {
  fr: () => import('../i18n/fr.json'),
  en: () => import('../i18n/en.json'),
};

/** Signal-based translations. Templates call `t('key', {name})`; reading the language signal re-renders on change. */
@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly settings = inject(Settings);
  private readonly dicts: Partial<Record<Lang, Dict>> = {};
  private readonly loading = new Map<Lang, Promise<void>>();
  // Switches only once its dictionary is loaded, so templates never render raw keys.
  private readonly active = signal<Lang>(this.settings.value().lang);
  readonly lang = this.active.asReadonly();
  private readonly nf = computed(() => new Intl.NumberFormat(this.lang()));
  private readonly df = computed(() => new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeStyle: 'short' }));
  /** Resolves once the current language is usable. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.activate(this.active());
    effect(() => { void this.activate(this.settings.value().lang); });
  }

  readonly t = (key: string, params?: Record<string, string | number>): string => {
    const s = this.dicts[this.active()]?.[key] ?? this.dicts.en?.[key] ?? key;
    return params ? s.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`)) : s;
  };
  readonly number = (n: number, digits?: number): string =>
    digits === undefined ? this.nf().format(n) : n.toLocaleString(this.lang(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  readonly date = (d: Date | string | number): string => this.df().format(new Date(d));

  private activate(lang: Lang): Promise<void> {
    if (lang !== 'en') void this.load('en').catch(() => undefined); // English fallback for missing keys
    return this.load(lang)
      .then(() => { if (this.settings.value().lang === lang) this.active.set(lang); })
      .catch((err) => console.error(err));
  }

  private load(lang: Lang): Promise<void> {
    let p = this.loading.get(lang);
    if (!p) {
      p = loaders[lang]().then(
        (m) => { this.dicts[lang] = m.default; },
        (err) => { this.loading.delete(lang); throw err; },
      );
      this.loading.set(lang, p);
    }
    return p;
  }
}
