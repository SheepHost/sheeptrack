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
  private readonly rtf = computed(() => new Intl.RelativeTimeFormat(this.lang(), { numeric: 'auto' }));
  private readonly tf = computed(() => new Intl.DateTimeFormat(this.lang(), { timeStyle: 'short' }));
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
  /**
   * Lists read faster with "Today, 10:09" / "Yesterday, 10:09" (calendar days of the viewer); anything older, or in the
   * future, keeps the full date. Invalid input gives "-". Put the exact `date()` in a tooltip next to it.
   */
  readonly recent = (d: Date | string | number, now: Date = new Date()): string => {
    const at = new Date(d);
    if (Number.isNaN(at.getTime())) return '-';
    const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
    const back = Math.round((day(now) - day(at)) / 86_400_000);
    if (back !== 0 && back !== 1) return this.date(at);
    const word = this.rtf().format(-back, 'day');
    return `${word.charAt(0).toLocaleUpperCase(this.lang())}${word.slice(1)}, ${this.tf().format(at)}`;
  };
  /** 0.123 -> "12.3%"; null -> "-". */
  readonly pct = (v: number | null | undefined, digits = 1): string => (v == null ? '-' : `${this.number(v * 100, digits)}%`);
  /** Seconds: 90 -> "1.5 min", 7200 -> "2 h", 400000 -> "4.6 d"; null -> "-". */
  readonly duration = (s: number | null | undefined): string => {
    if (s == null) return '-';
    if (s < 60) return `${Math.round(s)} s`;
    return s < 3600 ? `${this.number(s / 60, 1)} min` : s < 86400 ? `${this.number(s / 3600, 1)} h` : `${this.number(s / 86400, 1)} d`;
  };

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
