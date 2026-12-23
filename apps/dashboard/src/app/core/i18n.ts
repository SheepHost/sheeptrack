import { Injectable, InjectionToken, computed, effect, inject, signal } from '@angular/core';
import { Lang, Settings } from './settings';

type Dict = Record<string, string>;

// Dictionaries are lazy chunks, kept out of the initial bundle. The active one is awaited at startup (`ready`, see app.config.ts).
type Loaders = Record<Lang, () => Promise<{ default: Dict }>>;
/** Where the dictionaries come from (replaced in tests to simulate a chunk that fails to load). */
export const I18N_LOADERS = new InjectionToken<Loaders>('I18N_LOADERS', {
  factory: () => ({
    fr: () => import('../i18n/fr.json'),
    en: () => import('../i18n/en.json'),
  }),
});

/** Signal-based translations. Templates call `t('key', {name})`; reading the language signal re-renders on change. */
@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly settings = inject(Settings);
  private readonly loaders = inject(I18N_LOADERS);
  private readonly dicts: Partial<Record<Lang, Dict>> = {};
  /** Bumped when a dictionary arrives: `t()` reads it, so what was rendered with keys (or the fallback) is rendered again. */
  private readonly loaded = signal(0);
  private readonly loading = new Map<Lang, Promise<void>>();
  // Switches only once its dictionary is loaded, so templates never render raw keys.
  private readonly active = signal<Lang>(this.settings.value().lang);
  readonly lang = this.active.asReadonly();
  private readonly nf = computed(() => new Intl.NumberFormat(this.lang()));
  private readonly df = computed(() => new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeStyle: 'short' }));
  /** Bumped when the calendar day changes (midnight, or the tab waking up), so `recent()` labels computed earlier refresh. */
  private readonly day = signal(0);
  private clock = false;
  private readonly rtf = computed(() => new Intl.RelativeTimeFormat(this.lang(), { numeric: 'auto' }));
  private readonly tf = computed(() => new Intl.DateTimeFormat(this.lang(), { timeStyle: 'short' }));
  /** Resolves once the current language is usable. */
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.activate(this.active());
    effect(() => { void this.activate(this.settings.value().lang); });
  }

  readonly t = (key: string, params?: Record<string, string | number>): string => {
    this.loaded();
    const s = this.dicts[this.active()]?.[key] ?? this.dicts.en?.[key] ?? key;
    return params ? s.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`)) : s;
  };
  readonly number = (n: number, digits?: number): string =>
    digits === undefined ? this.nf().format(n) : n.toLocaleString(this.lang(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  /** Invalid input gives "-" (Intl throws a RangeError on it, which would break the whole view). */
  readonly date = (d: Date | string | number): string => { const at = new Date(d); return Number.isNaN(at.getTime()) ? '-' : this.df().format(at); };
  /**
   * Lists read faster with "Today, 10:09" / "Yesterday, 10:09" (calendar days of the viewer); anything older, or in the
   * future, keeps the full date. Invalid input gives "-". Put the exact `date()` in a tooltip next to it.
   */
  readonly recent = (d: Date | string | number, now?: Date): string => {
    if (!now) { this.startClock(); this.day(); now = new Date(); } // reading `day` is what refreshes a stale "Today"
    const at = new Date(d);
    if (Number.isNaN(at.getTime())) return '-';
    const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
    const back = Math.round((day(now) - day(at)) / 86_400_000);
    if (at.getTime() > now.getTime() || (back !== 0 && back !== 1)) return this.date(at); // later today is still the future
    const word = this.rtf().format(-back, 'day');
    return `${word.charAt(0).toLocaleUpperCase(this.lang())}${word.slice(1)}, ${this.tf().format(at)}`;
  };
  private startClock(): void {
    if (this.clock || typeof document === 'undefined') return;
    this.clock = true;
    const bump = () => this.day.update((n) => n + 1);
    const arm = () => {
      const t = new Date(); const next = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, 0, 0, 1);
      setTimeout(() => { bump(); arm(); }, Math.max(1000, next.getTime() - t.getTime()));
    };
    arm();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) bump(); }); // timers sleep with the tab
  }
  /** What follows a percentage: French puts a (non-breaking) space before the sign. */
  readonly pctSign = computed(() => (this.lang() === 'fr' ? '\u00a0%' : '%'));
  /** 0.123 -> "12.3%" ("12,3 %" in French); null -> "-". */
  readonly pct = (v: number | null | undefined, digits = 1): string => (v == null ? '-' : `${this.number(v * 100, digits)}${this.pctSign()}`);
  /** An amount of money in its currency: "1,234.50 €" ("1 234,50 €" in French). null: the currency is not known, and it says so. `round`: no cents from 10,000 up. */
  readonly money = (amount: number, currency: string | null, round = false): string => {
    const v = amount || 0; // -0 would read "-0.00"
    if (!currency) return `${this.number(v, 2)} (${this.t('revenue.noCurrency')})`;
    try { return new Intl.NumberFormat(this.lang(), { style: 'currency', currency, ...(round && Math.abs(v) >= 10_000 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).format(v); }
    catch { return `${this.number(v, 2)} ${currency}`; }
  };
  /** Seconds: 90 -> "1.5 min", 7200 -> "2 h", 400000 -> "4.6 d" ("4,6 j" in French); null -> "-". */
  readonly duration = (s: number | null | undefined): string => {
    if (s == null) return '-';
    if (Math.round(s) < 60) return `${Math.round(s)} s`;
    return s < 3600 ? `${this.number(s / 60, 1)} min` : s < 86400 ? `${this.number(s / 3600, 1)} h` : `${this.number(s / 86400, 1)} ${this.lang() === 'fr' ? 'j' : 'd'}`;
  };

  private activate(lang: Lang): Promise<void> {
    if (lang !== 'en') void this.load('en').catch(() => undefined); // English fallback for missing keys
    return this.load(lang)
      .then(() => { if (this.settings.value().lang === lang) this.active.set(lang); })
      .catch((err) => {
        console.error(err);
        // The dictionary of the language in use cannot be loaded: fall back to English, which is also the fallback of the missing keys.
        if (lang !== 'en' && this.settings.value().lang === lang && !this.dicts[this.active()]) return this.load('en').then(() => { this.active.set('en'); }, (e) => console.error(e));
        return undefined;
      });
  }

  private load(lang: Lang): Promise<void> {
    let p = this.loading.get(lang);
    if (!p) {
      p = this.loaders[lang]().then(
        (m) => { this.dicts[lang] = m.default; this.loaded.update((n) => n + 1); },
        (err) => { this.loading.delete(lang); throw err; },
      );
      this.loading.set(lang, p);
    }
    return p;
  }
}
