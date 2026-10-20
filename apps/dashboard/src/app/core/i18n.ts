import { Injectable, computed, inject } from '@angular/core';
import fr from '../i18n/fr.json';
import en from '../i18n/en.json';
import { Settings } from './settings';

const dict: Record<string, Record<string, string>> = { fr, en };

/** Signal-based translations. Templates call `t('key', {name})`; reading the language signal re-renders on change. */
@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly settings = inject(Settings);
  readonly lang = computed(() => this.settings.value().lang);
  private readonly nf = computed(() => new Intl.NumberFormat(this.lang()));
  private readonly df = computed(() => new Intl.DateTimeFormat(this.lang(), { dateStyle: 'medium', timeStyle: 'short' }));

  readonly t = (key: string, params?: Record<string, string | number>): string => {
    const s = dict[this.lang()][key] ?? dict['en'][key] ?? key;
    return params ? s.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`)) : s;
  };
  readonly number = (n: number, digits?: number): string =>
    digits === undefined ? this.nf().format(n) : n.toLocaleString(this.lang(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  readonly date = (d: Date | string | number): string => this.df().format(new Date(d));
}
