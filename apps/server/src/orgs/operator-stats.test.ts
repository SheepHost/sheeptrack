import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateMrr, MAX_PAGE_SIZE, parseOrgListQuery, stripeDashboard, type MrrOrg, type MrrPrice } from './operator-stats.js';

const org = (o: Partial<MrrOrg> = {}): MrrOrg => ({ billingStatus: 'active', billingCurrency: 'eur', stripeSubscriptionId: 'sub_1', billingPlan: 'premium', billingSeats: 0, plan: null, ...o });
const price = (productKey: string, currency: string, unitAmount: number | null, active = true): MrrPrice => ({ productKey, currency, unitAmount, active });
const PRICES = [price('premium', 'eur', 1999), price('premium', 'usd', 2199), price('enterprise', 'eur', 1499), price('starter', 'eur', 899)];

test('estimateMrr: no organization, no revenue', () => {
  assert.deepEqual(estimateMrr([], PRICES, 'eur'), { byCurrency: [], unpriced: 0 });
});

test('estimateMrr: Premium = its price, Enterprise = its price x the paid seats, per currency', () => {
  const r = estimateMrr([org({ billingPlan: 'enterprise', billingSeats: 5 }), org(), org({ billingCurrency: 'usd' })], PRICES, 'eur');
  assert.deepEqual(r.byCurrency, [{ currency: 'eur', amountCents: 5 * 1499 + 1999, subscriptions: 2 }, { currency: 'usd', amountCents: 2199, subscriptions: 1 }]);
  assert.equal(r.unpriced, 0);
});

test('estimateMrr: Starter = its own price, once; without a price in the currency it is unpriced', () => {
  const r = estimateMrr([org({ billingPlan: 'starter', billingSeats: 4 }), org({ billingPlan: 'starter', billingCurrency: 'usd' })], PRICES, 'eur');
  assert.deepEqual(r, { byCurrency: [{ currency: 'eur', amountCents: 899, subscriptions: 1 }], unpriced: 1 });
});

test('estimateMrr: only subscriptions in status active count, and only with a subscription id', () => {
  const r = estimateMrr([
    org({ billingStatus: 'trialing' }), org({ billingStatus: 'past_due' }), org({ billingStatus: 'canceled' }),
    org({ billingStatus: 'none' }), org({ stripeSubscriptionId: null }),
  ], PRICES, 'eur');
  assert.deepEqual(r, { byCurrency: [], unpriced: 0 });
});

test('estimateMrr: legacy plan subscription uses the displayed plan price; unknown prices are counted, never guessed as 0', () => {
  const r = estimateMrr([
    org({ billingPlan: 'free', plan: { stripePriceId: 'price_pro', monthlyPriceCents: 4900 } }),
    org({ billingPlan: 'free', plan: { stripePriceId: 'price_pro', monthlyPriceCents: null } }), // plan without a displayed price
    org({ billingPlan: 'enterprise', billingSeats: 0 }), // Enterprise with no seat count yet
    org({ billingCurrency: 'chf' }), // no price in that currency
  ], PRICES, 'eur');
  assert.deepEqual(r.byCurrency, [{ currency: 'eur', amountCents: 4900, subscriptions: 1 }]);
  assert.equal(r.unpriced, 3);
});

test('estimateMrr: unknown currency falls back to the default one, inactive or unread prices are ignored', () => {
  const r = estimateMrr([org({ billingCurrency: null })], [price('premium', 'eur', 100, false), price('premium', 'eur', null), price('premium', 'eur', 700)], 'EUR');
  assert.deepEqual(r.byCurrency, [{ currency: 'eur', amountCents: 700, subscriptions: 1 }]);
});

test('estimateMrr: a free paid subscription (no sold plan, no operator plan) is unpriced, not counted as 0', () => {
  assert.deepEqual(estimateMrr([org({ billingPlan: 'free' })], PRICES, 'eur'), { byCurrency: [], unpriced: 1 });
});

test('parseOrgListQuery: defaults', () => {
  assert.deepEqual(parseOrgListQuery({}), { q: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25, status: undefined, planId: undefined, billingStatus: undefined });
  assert.equal(parseOrgListQuery({ sort: 'name' }).dir, 'asc');
});

test('parseOrgListQuery: bounds are exact (page 1, page size 1 and the maximum accepted; 0 and max+1 refused)', () => {
  assert.equal(parseOrgListQuery({ page: '1', pageSize: '1' }).pageSize, 1);
  assert.equal(parseOrgListQuery({ pageSize: String(MAX_PAGE_SIZE) }).pageSize, MAX_PAGE_SIZE);
  for (const bad of [{ page: '0' }, { page: '-1' }, { page: '1.5' }, { page: 'abc' }, { page: '1e3' }, { pageSize: '0' }, { pageSize: String(MAX_PAGE_SIZE + 1) }, { page: '99999999999999999999' }]) {
    assert.throws(() => parseOrgListQuery(bad), /must be an integer/, JSON.stringify(bad));
  }
});

test('parseOrgListQuery: sort, dir, status, plan and status filters are whitelisted; repeated parameters are refused', () => {
  for (const bad of [{ sort: 'password' }, { sort: 'name;drop' }, { dir: 'up' }, { status: 'gone' }, { planId: 'x' }, { billingStatus: 'Active;' }, { q: 'a'.repeat(101) }, { q: ['a', 'b'] }, { page: ['1', '2'] }]) {
    assert.throws(() => parseOrgListQuery(bad), Error, JSON.stringify(bad));
  }
  const ok = parseOrgListQuery({ sort: 'members', dir: 'desc', status: 'deleting', planId: 'none', billingStatus: 'past_due', q: '  Acme  ' });
  assert.deepEqual(ok, { q: 'Acme', sort: 'members', dir: 'desc', page: 1, pageSize: 25, status: 'deleting', planId: 'none', billingStatus: 'past_due' });
  assert.equal(parseOrgListQuery({ planId: '3F2504E0-4F89-41D3-9A0C-0305E82C3301' }).planId, '3F2504E0-4F89-41D3-9A0C-0305E82C3301');
  assert.equal(parseOrgListQuery({ q: 'a'.repeat(100) }).q.length, 100);
  assert.equal(parseOrgListQuery({ q: '' }).q, '');
});

test('stripeDashboard: mode comes from the key prefix, links are encoded, absent ids give no link', () => {
  assert.deepEqual(stripeDashboard('sk_test_x', { customer: 'cus_1', subscription: 'sub_1' }), { mode: 'test', customerUrl: 'https://dashboard.stripe.com/test/customers/cus_1', subscriptionUrl: 'https://dashboard.stripe.com/test/subscriptions/sub_1' });
  assert.equal(stripeDashboard('sk_live_x', { customer: 'cus_1' }).customerUrl, 'https://dashboard.stripe.com/customers/cus_1');
  assert.equal(stripeDashboard('rk_test_x', {}).mode, 'test');
  assert.equal(stripeDashboard('weird', {}).mode, 'unknown');
  assert.deepEqual(stripeDashboard(undefined, { customer: null }), { mode: null, customerUrl: null, subscriptionUrl: null });
  assert.equal(stripeDashboard('sk_live_x', { customer: 'cus/../x?y' }).customerUrl, 'https://dashboard.stripe.com/customers/cus%2F..%2Fx%3Fy');
});
