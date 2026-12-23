import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { RankedRevenue } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { currencyChoice, currencyInName, currencyOptions, EXTRA_ROWS, moneyText, sameSetting, toSetting, withRevenue } from './revenue.logic';

describe('revenue helpers', () => {
  it('builds the setting only once the three answers are there', () => {
    expect(toSetting(' purchase ', 'amount', 'c:EUR')).toEqual({ event: 'purchase', amountProperty: 'amount', currency: 'EUR' });
    expect(toSetting('purchase', 'amount', 'p:c:odd')).toEqual({ event: 'purchase', amountProperty: 'amount', currencyProperty: 'c:odd' });
    for (const [e, a, c] of [['', 'amount', 'c:EUR'], ['purchase', ' ', 'c:EUR'], ['purchase', 'amount', ''], ['purchase', 'amount', 'p:']]) expect(toSetting(e, a, c)).toBeNull();
  });
  it('compares settings by content, a property never equals a code', () => {
    const eur = { event: 'e', amountProperty: 'a', currency: 'EUR' };
    expect(sameSetting(eur, { ...eur })).toBe(true);
    expect(sameSetting(eur, { event: 'e', amountProperty: 'a', currencyProperty: 'EUR' })).toBe(false);
    expect(sameSetting(null, null)).toBe(false);
    expect(currencyChoice({ currencyProperty: 'cur' })).toBe('p:cur');
  });
  it('reads the currency at the end of a property name, and only there', () => {
    expect(['amount_eur', 'total-USD', 'priceGBP', 'eur'].map(currencyInName)).toEqual(['EUR', 'USD', 'GBP', '']);
    expect(['amount', 'total_net', 'europe', 'order_xyz', ''].map(currencyInName)).toEqual(['', '', '', '', '']);
  });
  it('puts the currencies already seen first, each code once', () => {
    const o = currencyOptions('fr', ['JPY', 'USD']).map((x) => x.value);
    expect(o.slice(0, 4)).toEqual(['JPY', 'USD', 'EUR', 'GBP']);
    expect(new Set(o).size).toBe(o.length);
    expect(currencyOptions('fr').find((x) => x.value === 'EUR')?.label).toBe('Euro (EUR)');
  });
  it('adds the revenue to the visits, and the sources that sold without a visit in the period', () => {
    const r = (value: string, buyers = 1): RankedRevenue => ({ value, buyers, purchases: buyers, amounts: [{ currency: 'EUR', amount: buyers * 10 }] });
    const rows = withRevenue([{ value: 'google', pageviews: 5, visitors: 3 }, { value: 'bing', pageviews: 1, visitors: 1 }], [r('news', 4), r('google', 2), r('(none)', 9)], ['(none)']);
    expect(rows.map((x) => [x.value, x.visitors, x.revenue?.buyers ?? null])).toEqual([['google', 3, 2], ['bing', 1, null], ['news', null, 4]]);
    expect(withRevenue([], Array.from({ length: 20 }, (_, i) => r(`s${i}`)))).toHaveLength(EXTRA_ROWS);
    expect(withRevenue([], [])).toEqual([]);
  });
  it('writes amounts in their own currency, never added together', async () => {
    const i18n = TestBed.inject(I18n); await i18n.ready;
    const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
    expect(plain(i18n.money(-0, 'EUR'))).not.toContain('-');
    expect(plain(i18n.money(9999.5, 'EUR', true))).toMatch(/9.999[.,]50/);
    expect(plain(i18n.money(10_000.5, 'EUR', true))).not.toMatch(/[.,]50/);
    expect(i18n.money(5, null)).toContain('(');
    expect(plain(moneyText([{ currency: 'EUR', amount: 1 }, { currency: 'USD', amount: 2 }], i18n.money))).toMatch(/1[.,]00.*, .*2[.,]00/);
    expect(moneyText([], i18n.money)).toBe('-');
  });
});
