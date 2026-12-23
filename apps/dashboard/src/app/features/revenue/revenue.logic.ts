// Pure helpers of the revenue setting and of its columns.
import type { Money, RankedRevenue, Revenue, RevenueSetting } from '../../core/api-analytics';
import type { Ranked } from '../../core/api-observe';

/** All the ISO 4217 codes the browser knows: the server accepts the same list. */
export const CURRENCIES: readonly string[] = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('currency') ?? ['CAD', 'CHF', 'EUR', 'GBP', 'USD'];
const COMMON = ['EUR', 'USD', 'GBP', 'CHF', 'CAD'];

/** "Euro (EUR)", the most common ones first, then by name in the language of the page. `first`: codes to put on top (those already seen). */
export function currencyOptions(lang: string, first: readonly string[] = []): { value: string; label: string }[] {
  const names = new Intl.DisplayNames(lang, { type: 'currency' });
  const label = (c: string) => { const n = names.of(c) ?? c; return n === c ? c : `${n.charAt(0).toLocaleUpperCase(lang)}${n.slice(1)} (${c})`; };
  const top = [...new Set([...first, ...COMMON])];
  const rest = CURRENCIES.filter((c) => !top.includes(c)).map((c) => ({ value: c, label: label(c) })).sort((a, b) => a.label.localeCompare(b.label, lang));
  return [...top.map((c) => ({ value: c, label: label(c) })), ...rest];
}

/** The currency field holds either one code ("c:EUR") or the property that names it ("p:currency"). */
export const currencyChoice = (r: Pick<RevenueSetting, 'currency' | 'currencyProperty'>): string => (r.currencyProperty ? `p:${r.currencyProperty}` : r.currency ? `c:${r.currency}` : '');

/** The setting the form describes, null while a field is missing. */
export function toSetting(event: string, amountProperty: string, choice: string): RevenueSetting | null {
  const e = event.trim(), a = amountProperty.trim(), v = choice.slice(2);
  if (!e || !a || !v) return null;
  return choice.startsWith('p:') ? { event: e, amountProperty: a, currencyProperty: v } : { event: e, amountProperty: a, currency: v };
}
export const sameSetting = (a: RevenueSetting | null | undefined, b: RevenueSetting | null | undefined): boolean =>
  !!a && !!b && a.event === b.event && a.amountProperty === b.amountProperty && currencyChoice(a) === currencyChoice(b);

/** "amount_eur", "totalUSD": the currency a property name ends with, "" when it names none. */
export function currencyInName(key: string): string {
  const m = /(?:[_\-. ]([A-Za-z]{3})|[a-z0-9]([A-Z]{3}))$/.exec(key), code = (m?.[1] ?? m?.[2] ?? '').toUpperCase();
  return CURRENCIES.includes(code) ? code : '';
}

/** Rows without a visit in the period are added below the ranked ones (the visit that brought the buyer can be up to 30 days older). */
export const EXTRA_ROWS = 5;
export interface RankedWithRevenue { value: string; pageviews: number | null; visitors: number | null; revenue: Revenue | null }
/** Buyers and revenue next to the visits of each source or campaign. `skip`: labels that are not one ("(none)" among the campaigns). */
export function withRevenue(rows: Ranked[], revenue: RankedRevenue[], skip: readonly string[] = []): RankedWithRevenue[] {
  const by = new Map(revenue.map((r) => [r.value, r])), seen = new Set(rows.map((r) => r.value));
  return [
    ...rows.map((r) => ({ value: r.value, pageviews: r.pageviews, visitors: r.visitors, revenue: by.get(r.value) ?? null })),
    ...revenue.filter((r) => !seen.has(r.value) && !skip.includes(r.value)).slice(0, EXTRA_ROWS).map((r) => ({ value: r.value, pageviews: null, visitors: null, revenue: r })),
  ];
}

/** Amounts on one line, for a CSV cell or a sentence. */
export const moneyText = (amounts: Money[], money: (amount: number, currency: string | null) => string): string => amounts.map((m) => money(m.amount, m.currency)).join(', ') || '-';
