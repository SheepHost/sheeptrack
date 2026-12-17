// Stripe Tax on Checkout: an operator switch (off by default) that adds automatic tax, billing address and tax id collection to the sessions.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';
import { startFakeStripe, type FakeStripe } from './fake-stripe.js';

const run = randomUUID().slice(0, 8);
const OPERATOR = `tax-op-${run}@e2e.test`;
const PREMIUM = `price_tax_prem_${run}`, LEGACY = `price_tax_legacy_${run}`;
let h: Harness, stripe: FakeStripe, operator: Client;

before(async () => {
  stripe = await startFakeStripe();
  process.env.STRIPE_SECRET_KEY = 'sk_test_tax';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_tax';
  process.env.STRIPE_API_BASE = stripe.base;
  process.env.OPERATOR_EMAILS = OPERATOR;
  h = await start();
  stripe.prices.set(PREMIUM, { id: PREMIUM, active: true, currency: 'eur', type: 'recurring', unit_amount: 1999, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 }, tax_behavior: 'exclusive' });
  stripe.prices.set(LEGACY, { id: LEGACY, active: true, currency: 'eur', type: 'recurring', unit_amount: 4900, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } });
  await h.owner.query('INSERT INTO billing_prices (stripe_price_id, product_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [PREMIUM, 'premium']);
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR, password: 'correct horse battery', organizationName: `tax-op-${run}` })).status, 201);
  await h.owner.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR]);
});
after(async () => {
  await h?.owner.query(`UPDATE billing_settings SET tax_enabled = false WHERE id = 'default'`).catch(() => undefined);
  await h?.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = $1', [PREMIUM]).catch(() => undefined);
  await h?.close(); await stripe?.close();
});

const setTax = (on: unknown) => operator.req('PATCH', '/api/v1/operator/billing/settings', { taxEnabled: on });
const TAX_KEYS = ['automatic_tax', 'billing_address_collection', 'tax_id_collection', 'customer_update'];

test('off by default: the Checkout session carries no tax parameter and the catalog says no tax', async () => {
  assert.equal((await h.owner.query(`SELECT tax_enabled FROM billing_settings WHERE id = 'default'`)).rows[0].tax_enabled, false);
  const o = await signup(h.base, `tax-off-${run}`);
  const r = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { plan: 'premium', currency: 'eur' });
  assert.equal(r.status, 201, r.text);
  const body = stripe.lastCheckout()!;
  for (const k of TAX_KEYS) assert.equal(body[k], undefined, `${k} not sent`);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.taxEnabled, false);
});

test('operator setting: validated, operator only, recorded in the operator journal', async () => {
  for (const bad of ['yes', 1, null]) assert.equal((await setTax(bad)).status, 400, String(bad));
  const stranger = await signup(h.base, `tax-stranger-${run}`);
  const denied = await stranger.client.req('PATCH', '/api/v1/operator/billing/settings', { taxEnabled: true });
  assert.ok(denied.status === 403 || denied.status === 404, String(denied.status));
  assert.equal((await h.owner.query(`SELECT tax_enabled FROM billing_settings WHERE id = 'default'`)).rows[0].tax_enabled, false);
  const ok = await setTax(true);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.taxEnabled, true);
  assert.equal((await operator.req('GET', '/api/v1/operator/billing')).json.settings.taxEnabled, true);
  const log = await h.owner.query(`SELECT metadata FROM operator_audit_log WHERE action = 'operator.billing.settings' ORDER BY ts DESC LIMIT 1`);
  assert.deepEqual(log.rows[0].metadata.fields, ['taxEnabled']);
  // Other settings are left as they were.
  assert.equal((await setTax(true)).json.defaultCurrency, ok.json.defaultCurrency);
});

test('on: automatic tax, required billing address, tax id collection and the customer updates Stripe needs for an existing customer', async () => {
  assert.equal((await setTax(true)).status, 200);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.taxEnabled, true);
  const o = await signup(h.base, `tax-on-${run}`);
  const r = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { plan: 'premium', currency: 'eur' });
  assert.equal(r.status, 201, r.text);
  const body = stripe.lastCheckout()!;
  assert.deepEqual(body.automatic_tax, { enabled: 'true' });
  assert.equal(body.billing_address_collection, 'required');
  assert.deepEqual(body.tax_id_collection, { enabled: 'true' });
  assert.deepEqual(body.customer_update, { address: 'auto', name: 'auto' });
  assert.equal(body.customer, `cus_${o.orgId}`, 'still the organization’s own customer');
  assert.equal(body.mode, 'subscription');
});

test('on: the legacy checkout of an operator plan gets the same parameters', async () => {
  assert.equal((await setTax(true)).status, 200);
  const o = await signup(h.base, `tax-legacy-${run}`);
  const plan = (await h.owner.query('INSERT INTO plans (name, limits, stripe_price_id, monthly_price_cents) VALUES ($1, $2, $3, 4900) RETURNING id', [`tax-legacy-${run}`, '{}', LEGACY])).rows[0].id;
  await h.owner.query('UPDATE organizations SET plan_id = $2 WHERE id = $1', [o.orgId, plan]);
  const r = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { planId: plan });
  assert.equal(r.status, 201, r.text);
  const body = stripe.lastCheckout()!;
  assert.deepEqual(body.automatic_tax, { enabled: 'true' });
  assert.deepEqual(body.customer_update, { address: 'auto', name: 'auto' });
});

test('on, but Stripe Tax not set up in the Stripe account: a readable 502, nothing recorded, and the owner can try again once fixed', async () => {
  assert.equal((await setTax(true)).status, 200);
  stripe.state.taxReady = false;
  try {
    const o = await signup(h.base, `tax-broken-${run}`);
    const r = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { plan: 'premium', currency: 'eur' });
    assert.equal(r.status, 502, r.text);
    assert.match(r.json.message, /payment page could not be created/);
    assert.doesNotMatch(r.text, /stripe\.com\/docs/, 'the Stripe setup message stays in the server log');
    assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM audit_log WHERE organization_id = $1 AND action = 'billing.checkout'`, [o.orgId])).rows[0].n, 0);
    stripe.state.taxReady = true;
    const again = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { plan: 'premium', currency: 'eur' });
    assert.equal(again.status, 201, again.text);
  } finally { stripe.state.taxReady = true; }
});

test('switching it off again: the next session is back to no tax parameter', async () => {
  assert.equal((await setTax(false)).status, 200);
  const o = await signup(h.base, `tax-back-${run}`);
  assert.equal((await o.client.req('POST', `/api/v1/organizations/${o.orgId}/billing/checkout`, { plan: 'premium', currency: 'eur' })).status, 201);
  const body = stripe.lastCheckout()!;
  for (const k of TAX_KEYS) assert.equal(body[k], undefined, `${k} not sent`);
});
