import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUERY, byteParts, formatBytes, isStripeUrl, pageCount, paramsFromQuery, parseAiCap, parseLimit, parsePrice, parsePriceId, priceToText, problemOf, queryFromParams, rangeOf, usageLines, validDate } from './admin.logic';

describe('list state in the address', () => {
  it('empty address = defaults', () => expect(queryFromParams({})).toEqual(DEFAULT_QUERY));
  it('round trip keeps only what differs from the default', () => {
    const q = { ...DEFAULT_QUERY, q: 'acme', sort: 'members' as const, dir: 'desc' as const, page: 3, pageSize: 50, status: 'suspended', billingStatus: 'past_due' };
    const p = paramsFromQuery(q);
    expect(p['sort']).toBe('members'); expect(p['dir']).toBe('desc'); expect(p['page']).toBe(3);
    expect(paramsFromQuery(DEFAULT_QUERY)).toEqual({ q: null, status: null, planId: null, billingStatus: null, sort: null, dir: null, page: null, pageSize: null });
    expect(queryFromParams(Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)])))).toEqual(q);
  });
  it('a name sorts ascending unless the address says otherwise', () => {
    expect(queryFromParams({ sort: 'name' }).dir).toBe('asc');
    expect(queryFromParams({ sort: 'name', dir: 'desc' }).dir).toBe('desc');
  });
  it('rejects anything it does not know: sort, page, page size, filters, repeated values', () => {
    expect(queryFromParams({ sort: 'password', page: '0', pageSize: '7', status: 'gone', planId: 'x', billingStatus: 'x;' })).toEqual(DEFAULT_QUERY);
    expect(queryFromParams({ page: '-1' }).page).toBe(1);
    expect(queryFromParams({ page: '1.5' }).page).toBe(1);
    expect(queryFromParams({ page: '99999999999999999999' }).page).toBe(1);
    expect(queryFromParams({ q: ['a', 'b'], page: ['2'] })).toEqual(DEFAULT_QUERY);
    expect(queryFromParams({ q: 'x'.repeat(500) }).q).toHaveLength(100);
  });
  it('accepts a plan id and "none"', () => {
    expect(queryFromParams({ planId: 'none' }).planId).toBe('none');
    expect(queryFromParams({ planId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301' }).planId).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
  });
});

describe('paging', () => {
  it('page count: at least one, exact at the edges', () => {
    expect(pageCount(0, 25)).toBe(1); expect(pageCount(1, 25)).toBe(1); expect(pageCount(25, 25)).toBe(1); expect(pageCount(26, 25)).toBe(2); expect(pageCount(500, 25)).toBe(20); expect(pageCount(501, 100)).toBe(6);
  });
  it('range', () => {
    expect(rangeOf(1, 25, 0, 0)).toEqual({ from: 0, to: 0 });
    expect(rangeOf(1, 25, 1, 1)).toEqual({ from: 1, to: 1 });
    expect(rangeOf(20, 25, 500, 25)).toEqual({ from: 476, to: 500 });
    expect(rangeOf(3, 10, 21, 1)).toEqual({ from: 21, to: 21 });
  });
});

describe('usage against limits', () => {
  const use = { events: 0, replay_sessions: 0, replay_bytes: 0 };
  it('no limit: no bar, never alarming, whatever the usage', () => {
    const l = usageLines({ ...use, events: 9e9 }, {})[0];
    expect(l).toMatchObject({ limit: null, pct: null, tone: 'ok' });
  });
  it('thresholds: below 80 % ok, from 80 % warn, from 100 % danger; the bar stops at 100', () => {
    const at = (events: number) => usageLines({ ...use, events }, { events_per_month: 1000 })[0];
    expect(at(799).tone).toBe('ok'); expect(at(800).tone).toBe('warn'); expect(at(999).tone).toBe('warn'); expect(at(1000).tone).toBe('danger');
    expect(at(2500)).toMatchObject({ pct: 100, used: 2500, tone: 'danger' });
  });
  it('a limit of 0 is "blocked", not "unlimited"; unused = ok', () => {
    expect(usageLines(use, { events_per_month: 0 })[0]).toMatchObject({ limit: 0, pct: 0, tone: 'ok' });
    expect(usageLines({ ...use, events: 1 }, { events_per_month: 0 })[0]).toMatchObject({ limit: 0, pct: 100, tone: 'danger' });
  });
  it('rubbish limits and usage are ignored, not rendered as NaN', () => {
    const l = usageLines({ ...use, events: NaN }, { events_per_month: -5 })[0];
    expect(l).toMatchObject({ used: 0, limit: null });
  });
});

describe('plan form fields', () => {
  it('limits: empty = unlimited, whole numbers only', () => {
    expect(parseLimit('')).toBeNull(); expect(parseLimit('  ')).toBeNull(); expect(parseLimit('0')).toBe(0); expect(parseLimit(' 1000000 ')).toBe(1_000_000);
    for (const bad of ['-1', '1.5', '1e3', 'abc', '1 000', '9999999999999999']) expect(parseLimit(bad), bad).toBeUndefined();
  });
  it('price: decimals with . or , and two digits at most', () => {
    expect(parsePrice('', 'eur')).toBeNull(); expect(parsePrice('19.99', 'eur')).toBe(1999); expect(parsePrice('19,99', 'eur')).toBe(1999); expect(parsePrice('0', 'eur')).toBe(0); expect(parsePrice('14.9', 'eur')).toBe(1490); expect(parsePrice('0.29', 'eur')).toBe(29);
    for (const bad of ['-1', '1.999', 'abc', '1,000.00', '99999999']) expect(parsePrice(bad, 'eur'), bad).toBeUndefined();
    expect(priceToText(1999, 'eur')).toBe('19.99'); expect(priceToText(null, 'eur')).toBe(''); expect(priceToText(0, 'eur')).toBe('0.00');
    expect(parsePrice('4000', 'jpy')).toBe(4000); expect(parsePrice('40.5', 'jpy')).toBeUndefined(); expect(priceToText(4000, 'jpy')).toBe('4000');
  });
  it('Stripe price id', () => {
    expect(parsePriceId('')).toBeNull(); expect(parsePriceId(' price_1Abc ')).toBe('price_1Abc');
    for (const bad of ['prod_1', 'price_', 'price 1', 'PRICE_1 x']) expect(parsePriceId(bad), bad).toBeUndefined();
  });
});

describe('problemOf', () => {
  const http = (status: number, error?: unknown) => new HttpErrorResponse({ status, error });
  it('classifies and reads the message, string or list', () => {
    expect(problemOf(http(0))).toMatchObject({ kind: 'offline' });
    expect(problemOf(http(403))).toMatchObject({ kind: 'denied' });
    expect(problemOf(http(409, { message: 'Plan is still used by organizations', organizations: 3 }))).toMatchObject({ kind: 'conflict', message: 'Plan is still used by organizations', body: { organizations: 3 } });
    expect(problemOf(http(400, { message: ['a', 'b'] })).message).toBe('a, b');
    expect(problemOf(http(500, '<html>boom</html>'))).toMatchObject({ kind: 'server', message: '', body: {} });
    expect(problemOf(new Error('x')).kind).toBe('server');
  });
});

describe('formatBytes', () => {
  it('picks the unit at the 1024 edges', () => {
    expect(formatBytes('en', 0)).toMatch(/^0\s?byte/); expect(formatBytes('en', 1023)).toMatch(/^1,?023\s?byte/); expect(formatBytes('en', 1024)).toMatch(/^1\s?kB/i);
    expect(formatBytes('en', 1024 ** 3 * 1.5)).toMatch(/^1\.5\s?GB/); expect(formatBytes('fr', 1024 ** 3 * 1.5)).toMatch(/^1,5\s?Go/);
    expect(formatBytes('en', 5 * 1024 ** 5)).toMatch(/5,?120\s?TB/);
  });
  it('gives the value and the unit apart, for a figure that styles them', () => {
    expect(byteParts('fr', 512 * 1024 ** 2)).toEqual({ value: 512, unit: 'Mo' });
    expect(byteParts('en', 1024 ** 3 * 1.26)).toEqual({ value: 1.3, unit: 'GB' });
  });
  it('broken numbers read as 0', () => { for (const v of [NaN, -5, Infinity]) expect(formatBytes('en', v), String(v)).toMatch(/^0\s?byte/); });
});

describe('safe display', () => {
  it('dates', () => { expect(validDate('2026-12-06T10:00:00Z')).toBe(true); expect(validDate('nope')).toBe(false); expect(validDate(null)).toBe(false); });
  it('only links to Stripe are shown', () => {
    expect(isStripeUrl('https://dashboard.stripe.com/test/customers/cus_1')).toBe(true);
    for (const bad of ['http://dashboard.stripe.com/x', 'https://dashboard.stripe.com.evil.com/x', 'javascript:alert(1)', '', null, undefined]) expect(isStripeUrl(bad), String(bad)).toBe(false);
  });
});

describe('AI summaries monthly limit field', () => {
  it('accepts whole numbers from 0 to 1,000,000, with spaces between thousands', () => {
    expect(parseAiCap('0')).toBe(0);
    expect(parseAiCap(' 500 ')).toBe(500);
    expect(parseAiCap('1 000 000')).toBe(1_000_000);
    expect(parseAiCap('1 000')).toBe(1000); // what Intl writes in French
    expect(parseAiCap('999999')).toBe(999_999);
  });
  it('refuses the rest instead of guessing', () => {
    for (const bad of ['', ' ', '-1', '1000001', '1.5', '1,000', '1e3', 'abc', '12a', '10000000']) expect(parseAiCap(bad), bad).toBeUndefined();
  });
});
