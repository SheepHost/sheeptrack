// FR-ORG-14: self-serve billing against a local fake of the Stripe API (checkout, signed webhook, plan sync, portal, downgrade).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import pg from 'pg';
import type { AddressInfo } from 'node:net';
import { PLAN_MODULES, PLAN_UPCOMING } from '../billing/catalog.js';
import { Client, ssoLoaded, start, uuid7, type Harness } from './harness.js';

const run = randomUUID().slice(0, 8);
const WHSEC = 'whsec_e2e';
const OPERATOR_EMAIL = `billing-op-${run}@e2e.test`;
const FREE = `Free-${run}`, PRICE = `price_pro_${run}`, SUB = `sub_${run}`;
let CUS = '';
const PERIOD_END = 1_900_000_000;
// Catalog prices of the sold plans (the amounts and currencies live at the fake Stripe: the server reads them from there).
const P = {
  starterEur: `price_start_eur_${run}`, premiumEur: `price_prem_eur_${run}`, premiumUsd: `price_prem_usd_${run}`, enterpriseEur: `price_ent_eur_${run}`,
  // lines of the old per-project offer: no longer sold, still understood on subscriptions that carry them
  projectEur: `price_proj_eur_${run}`, ssoEur: `price_sso_eur_${run}`, aiEur: `price_ai_eur_${run}`,
  premiumGbp: `price_prem_gbp_${run}`, yearly: `price_yearly_${run}`, tiered: `price_tiered_${run}`, archived: `price_archived_${run}`, unknown: `price_unknown_${run}`, extraEur: `price_extra_eur_${run}`,
};

const calls: { method: string; path: string; body: URLSearchParams }[] = [];
/** `METHOD /path` → HTTP status the fake Stripe answers with instead of its normal reply. */
const forcedStatus = new Map<string, number>();
/** Latency of subscription reads: widens the window in which concurrent webhooks and changes interleave. */
let getDelayMs = 0;
interface FakeItem { id: string; price: { id: string }; quantity: number; current_period_end: number }
interface FakeSub { id: string; customer: string; status: string; currency?: string; cancel_at_period_end: boolean; items: { data: FakeItem[] }; pending_update?: { expires_at: number } }
/** Subscriptions whose next paid change needs a card confirmation (3-D Secure): `pending_if_incomplete` keeps it pending, `error_if_incomplete` answers 402. */
const needsAction = new Set<string>();
/** Changes waiting for their payment, as Stripe keeps them in `pending_update` (applied by `payPending`, dropped by `expirePending`). */
const pendingChanges = new Map<string, { items: Record<string, string>[]; cancel?: string }>();
const INVOICE_URL = 'https://invoice.stripe.test/i';
const fakePrices = new Map<string, Record<string, unknown>>([
  [P.premiumGbp, { id: P.premiumGbp, active: true, currency: 'gbp', type: 'recurring', unit_amount: 1799, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.projectEur, { id: P.projectEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 500, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.starterEur, { id: P.starterEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 899, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.premiumEur, { id: P.premiumEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 1999, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.premiumUsd, { id: P.premiumUsd, active: true, currency: 'usd', type: 'recurring', unit_amount: 2199, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.enterpriseEur, { id: P.enterpriseEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 1499, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.ssoEur, { id: P.ssoEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 2900, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.aiEur, { id: P.aiEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 1900, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.yearly, { id: P.yearly, active: true, currency: 'eur', type: 'recurring', unit_amount: 9900, billing_scheme: 'per_unit', recurring: { interval: 'year', interval_count: 1 } }],
  [P.tiered, { id: P.tiered, active: true, currency: 'eur', type: 'recurring', unit_amount: null, billing_scheme: 'tiered', tiers_mode: 'graduated', recurring: { interval: 'month', interval_count: 1 } }],
  [P.archived, { id: P.archived, active: false, currency: 'eur', type: 'recurring', unit_amount: 100, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.extraEur, { id: P.extraEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 3300, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
]);
const subs = new Map<string, FakeSub>();
const sessions: { id: string; customer: string; status: string }[] = [];
const subscription: FakeSub = { id: SUB, customer: CUS, status: 'active', cancel_at_period_end: false, items: { data: [{ id: 'si_legacy', price: { id: PRICE }, quantity: 1, current_period_end: PERIOD_END }] } };
subs.set(SUB, subscription);
let itemSeq = 0;
/** Items of a `POST /subscriptions/:id` as Stripe encodes them: `items[0][id]`, `items[0][quantity]`, `items[1][price]`, `items[2][deleted]`. */
function formItems(body: URLSearchParams) {
  const out = new Map<number, Record<string, string>>();
  for (const [k, v] of body) {
    const m = /^items\[(\d+)]\[(\w+)]$/.exec(k);
    if (m) out.set(Number(m[1]), { ...out.get(Number(m[1])), [m[2]]: v });
  }
  return [...out.values()];
}
function applyItems(s: FakeSub, items: Record<string, string>[]) {
  for (const it of items) {
    const current = it.id && s.items.data.find((i) => i.id === it.id);
    if (it.deleted === 'true') s.items.data = s.items.data.filter((i) => i.id !== it.id);
    else if (current) { if (it.price) current.price.id = it.price; if (it.quantity) current.quantity = Number(it.quantity); }
    else s.items.data.push({ id: `si_${++itemSeq}`, price: { id: it.price }, quantity: Number(it.quantity ?? 1), current_period_end: PERIOD_END });
  }
}
/** The customer confirmed the payment: Stripe applies the pending change. */
function payPending(sub: string) {
  const s = subs.get(sub)!, p = pendingChanges.get(sub)!;
  applyItems(s, p.items);
  if (p.cancel !== undefined) s.cancel_at_period_end = p.cancel === 'true';
  pendingChanges.delete(sub); delete s.pending_update; needsAction.delete(sub);
}
/** Nobody paid: Stripe drops the pending change (about 23 hours later). */
function expirePending(sub: string) { pendingChanges.delete(sub); delete subs.get(sub)!.pending_update; needsAction.delete(sub); }
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', async () => {
    const path = req.url!.split('?')[0];
    const body = new URLSearchParams(raw);
    calls.push({ method: req.method!, path, body });
    const send = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const forced = forcedStatus.get(`${req.method} ${path}`);
    if (forced) return send({ error: { message: 'forced failure' } }, forced);
    if (path === '/v1/customers') return send({ id: `cus_${body.get('metadata[org_id]')}` });
    if (path === '/v1/checkout/sessions' && req.method === 'GET') {
      const q = new URL(req.url!, 'http://x').searchParams;
      return send({ data: sessions.filter((x) => x.customer === q.get('customer') && x.status === q.get('status')), has_more: false });
    }
    if (path === '/v1/checkout/sessions') {
      const id = `cs_${++itemSeq}_${run}`;
      sessions.push({ id, customer: body.get('customer') ?? '', status: 'open' });
      return send({ id, url: 'https://checkout.stripe.test/s' });
    }
    const expire = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path);
    if (expire) { const x = sessions.find((s) => s.id === expire[1]); if (x) x.status = 'expired'; return send({ id: expire[1], status: 'expired' }); }
    if (path === '/v1/subscriptions' && req.method === 'GET') {
      const q = new URL(req.url!, 'http://x').searchParams;
      return send({ data: [...subs.values()].filter((x) => x.customer === q.get('customer')), has_more: false });
    }
    if (path === '/v1/billing_portal/sessions') return send({ url: 'https://billing.stripe.test/p' });
    const price = /^\/v1\/prices\/(.+)$/.exec(path);
    if (price) return fakePrices.has(price[1]) ? send(fakePrices.get(price[1])) : send({ error: { message: 'No such price' } }, 404);
    const sub = /^\/v1\/subscriptions\/(.+)$/.exec(path);
    const s = sub && subs.get(sub[1]);
    if (s) {
      if (req.method === 'GET' && getDelayMs) await new Promise((r) => setTimeout(r, getDelayMs));
      if (req.method === 'DELETE') s.status = 'canceled';
      if (req.method === 'POST') {
        const items = formItems(body);
        const behavior = body.get('payment_behavior');
        const invoice = body.get('expand[0]') === 'latest_invoice' ? { id: `in_${run}`, hosted_invoice_url: INVOICE_URL } : `in_${run}`;
        if (needsAction.has(s.id) && behavior === 'error_if_incomplete') return send({ error: { message: 'This payment requires additional user action', code: 'subscription_payment_intent_requires_action' } }, 402);
        if (needsAction.has(s.id) && behavior === 'pending_if_incomplete') {
          // Pending updates take only prices and quantities: a deleted line would be refused by Stripe.
          if (items.some((it) => it.deleted)) return send({ error: { message: 'items[deleted] is not supported with pending updates' } }, 400);
          pendingChanges.set(s.id, { items, cancel: body.get('cancel_at_period_end') ?? undefined });
          s.pending_update = { expires_at: Math.floor(Date.now() / 1000) + 82_800 };
          return send({ ...JSON.parse(JSON.stringify(s)), latest_invoice: invoice });
        }
        if (items.length) { pendingChanges.delete(s.id); delete s.pending_update; } // a later change of the lines drops a pending one
        applyItems(s, items);
        if (body.has('cancel_at_period_end')) s.cancel_at_period_end = body.get('cancel_at_period_end') === 'true';
        return send({ ...JSON.parse(JSON.stringify(s)), latest_invoice: invoice });
      }
      return send(JSON.parse(JSON.stringify(s)));
    }
    send({ error: { message: 'not found' } }, 404);
  });
});

let h: Harness;
let owner: Client, orgId: string, proId: string, operator: Client;
const catalogPriceIds = Object.values(P);

before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  process.env.STRIPE_API_BASE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.DEFAULT_PLAN = FREE;
  process.env.OPERATOR_EMAILS = OPERATOR_EMAIL;
  h = await start();
  // FREE has no quota of its own: the free allowance and the paid projects of the hosted offer apply (a plan with limits would override them).
  await h.owner.query(`INSERT INTO plans (name, limits) VALUES ($1, '{}')`, [FREE]);
  proId = (await h.owner.query(`INSERT INTO plans (name, limits, stripe_price_id, monthly_price_cents) VALUES ($1, '{"events_per_month": 1000000}', $2, 4900) RETURNING id`, [`Pro-${run}`, PRICE])).rows[0].id;
  owner = new Client(h.base);
  const s = await owner.req('POST', '/api/v1/auth/signup', { email: `billing-${run}@e2e.test`, password: 'correct horse battery', organizationName: `billing-${run}` });
  assert.equal(s.status, 201, s.text);
  orgId = (await owner.req('GET', '/api/v1/me')).json.currentOrganizationId;
  CUS = `cus_${orgId}`;
  subscription.customer = CUS;
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: 'correct horse battery', organizationName: `billing-op-${run}` })).status, 201);
  await h.owner.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]);
  await h.owner.query('DELETE FROM billing_prices'); // left over by an interrupted earlier run: this suite owns the catalog of the test database
});
after(async () => {
  await h?.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = ANY($1)', [catalogPriceIds]).catch(() => undefined);
  await h?.close(); fake.close();
});

const plan = async () => (await h.owner.query('SELECT p.name, o.billing_status, o.stripe_customer_id FROM organizations o LEFT JOIN plans p ON p.id = o.plan_id WHERE o.id = $1', [orgId])).rows[0];
async function webhook(event: object, signature?: string) {
  const { signStripePayload } = await import('../billing/stripe.js');
  const body = JSON.stringify(event);
  return new Client(h.base).req('POST', '/api/v1/billing/webhook', new TextEncoder().encode(body), { 'content-type': 'application/json', 'stripe-signature': signature ?? signStripePayload(body, WHSEC) });
}

test('new organizations start on DEFAULT_PLAN; an operator plan with a Stripe price (a special agreement) is never listed publicly nor to other organizations', async () => {
  assert.equal((await plan()).name, FREE);
  const r = await new Client(h.base).req('GET', '/api/v1/billing/plans');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { enabled: true, plans: [] }, 'the public list names no operator plan');
  const st = await owner.req('GET', `/api/v1/organizations/${orgId}/billing`);
  assert.deepEqual(st.json.plans, [], 'not assigned to this organization: not offered');
  assert.ok(!st.text.includes(`Pro-${run}`) && !st.text.includes(proId));
  const n = calls.length;
  assert.equal((await owner.req('POST', `/api/v1/organizations/${orgId}/billing/checkout`, { planId: proId })).status, 404, 'cannot be bought by an organization it is not assigned to');
  assert.equal(calls.length, n, 'Stripe was not called');
});

test('checkout creates the customer once and a subscription session for the plan price', async () => {
  await h.owner.query('UPDATE organizations SET plan_id = $2 WHERE id = $1', [orgId, proId]); // the operator assigns the special plan
  const st = await owner.req('GET', `/api/v1/organizations/${orgId}/billing`);
  assert.deepEqual(st.json.plans.map((p: { id: string; monthlyPriceCents: number }) => [p.id, p.monthlyPriceCents]), [[proId, 4900]], 'offered to the organization it is assigned to');
  const r = await owner.req('POST', `/api/v1/organizations/${orgId}/billing/checkout`, { planId: proId });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.url, 'https://checkout.stripe.test/s');
  const s = calls.find((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions')!;
  assert.equal(s.body.get('line_items[0][price]'), PRICE);
  assert.equal(s.body.get('client_reference_id'), orgId);
  assert.equal((await plan()).stripe_customer_id, CUS);
  assert.equal((await owner.req('POST', `/api/v1/organizations/${orgId}/billing/checkout`, { planId: randomUUID() })).status, 404);
});

test('webhook: bad signature rejected; completed checkout applies the paid plan', async () => {
  const ev = { id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', object: 'checkout.session', subscription: SUB, client_reference_id: orgId } } };
  assert.equal((await webhook(ev, 't=1,v1=00')).status, 400);
  assert.equal((await webhook(ev)).status, 200);
  const p = await plan();
  assert.equal(p.name, `Pro-${run}`);
  assert.equal(p.billing_status, 'active');
  const st = await owner.req('GET', `/api/v1/organizations/${orgId}/billing`);
  assert.equal(st.json.status, 'active');
  assert.equal(new Date(st.json.currentPeriodEnd).getTime(), 1_900_000_000_000);
});

test('an active subscription sends further changes to the portal', async () => {
  assert.equal((await owner.req('POST', `/api/v1/organizations/${orgId}/billing/checkout`, { planId: proId })).status, 409);
  // The webhook recognizes this subscription by the plan's Stripe price: the operator cannot change it under a paying organization.
  const moved = await operator.req('PATCH', `/api/v1/operator/plans/${proId}`, { stripePriceId: `price_other_${run}` });
  assert.equal(moved.status, 409, moved.text);
  assert.equal(moved.json.organizations, 1);
  assert.equal((await operator.req('PATCH', `/api/v1/operator/plans/${proId}`, { stripePriceId: null })).status, 409, 'nor remove it');
  assert.equal((await operator.req('PATCH', `/api/v1/operator/plans/${proId}`, { stripePriceId: PRICE, monthlyPriceCents: 4900 })).status, 200, 'the same price is no change');
  assert.equal((await h.owner.query('SELECT stripe_price_id FROM plans WHERE id = $1', [proId])).rows[0].stripe_price_id, PRICE);
  const r = await owner.req('POST', `/api/v1/organizations/${orgId}/billing/portal`);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.url, 'https://billing.stripe.test/p');
});

test('organization deletion is refused while the subscription renews', async () => {
  const r = await owner.req('POST', `/api/v1/organizations/${orgId}/deletion`, { graceDays: 1 });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.subscriptionActive, true);
});

test('a paid subscription on a price mapped to no plan gets DEFAULT_PLAN, not the previous plan', async () => {
  const ev = { id: 'evt_px', type: 'customer.subscription.updated', data: { object: { id: SUB, object: 'subscription' } } };
  subscription.items.data[0].price.id = `price_unknown_${run}`;
  assert.equal((await webhook(ev)).status, 200);
  assert.equal((await plan()).name, FREE);
  subscription.items.data[0].price.id = PRICE;
  assert.equal((await webhook(ev)).status, 200);
  assert.equal((await plan()).name, `Pro-${run}`);
});

test('cancelled subscription falls back to DEFAULT_PLAN, from the re-read state (replay-safe)', async () => {
  subscription.status = 'canceled';
  const ev = { id: 'evt_2', type: 'customer.subscription.deleted', data: { object: { id: SUB, object: 'subscription' } } };
  assert.equal((await webhook(ev)).status, 200);
  assert.equal((await webhook(ev)).status, 200, 'replayed event is harmless');
  const p = await plan();
  assert.equal(p.name, FREE);
  assert.equal(p.billing_status, 'canceled');
});

test('purging the organization cancels its live subscription at Stripe first', async () => {
  subscription.status = 'active';
  assert.equal((await webhook({ id: 'evt_3', type: 'customer.subscription.updated', data: { object: { id: SUB, object: 'subscription' } } })).status, 200);
  const { PurgeService } = await import('../retention/purge.service.js');
  await h.app.get(PurgeService).deleteOrganization(orgId);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === `/v1/subscriptions/${SUB}`), 'subscription cancelled');
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id=$1', [orgId])).rowCount, 0);
});

test('an API key cannot subscribe or open the billing portal, even with every scope', async () => {
  const org = new Client(h.base);
  const s = await org.req('POST', '/api/v1/auth/signup', { email: `billing-key-${run}@e2e.test`, password: 'correct horse battery', organizationName: `billing-key-${run}` });
  assert.equal(s.status, 201, s.text);
  const orgId2 = (await org.req('GET', '/api/v1/me')).json.currentOrganizationId as string;
  const project = (await org.req('POST', '/api/v1/projects', { name: 'k' })).json.id as string;
  const key = (await org.req('POST', `/api/v1/projects/${project}/api-keys`, { name: 'all', scopes: ['read', 'write'] })).json.secret as string;
  const bearer = new Client(h.base, { authorization: `Bearer ${key}` });
  const before = calls.length;
  for (const [path, body] of [['checkout', { planId: proId }], ['portal', {}]] as const) {
    const r = await bearer.req('POST', `/api/v1/organizations/${orgId2}/billing/${path}`, body);
    assert.ok(r.status === 403 || r.status === 404, `${path} → ${r.status} ${r.text}`);
  }
  assert.equal(calls.length, before, 'Stripe was not called');
});

/** An organization with a live Stripe subscription and a blob in the bucket, ready to be purged. */
async function purgeable(label: string) {
  const c = new Client(h.base);
  const email = `billing-${label}-${run}@e2e.test`;
  assert.equal((await c.req('POST', '/api/v1/auth/signup', { email, password: 'correct horse battery', organizationName: `billing-${label}-${run}` })).status, 201);
  const id = (await c.req('GET', '/api/v1/me')).json.currentOrganizationId as string;
  const sub = `sub_${label}_${run}`;
  await h.owner.query(`UPDATE organizations SET stripe_customer_id = $2, stripe_subscription_id = $3, billing_status = 'active' WHERE id = $1`, [id, `cus_${label}_${run}`, sub]);
  const { S3Service, orgPrefix } = await import('../core/s3.service.js');
  const s3 = h.app.get(S3Service);
  const key = `${orgPrefix(id)}marker-${label}.txt`;
  await s3.put(key, Buffer.from('x'), 'text/plain');
  return { id, sub, key, s3, alive: () => s3.get(key).then(() => true, () => false) };
}

test('purging an organization: a subscription already gone at Stripe (404) does not stop the purge', async () => {
  const o = await purgeable('gone');
  forcedStatus.set(`DELETE /v1/subscriptions/${o.sub}`, 404);
  try {
    const { PurgeService } = await import('../retention/purge.service.js');
    await h.app.get(PurgeService).deleteOrganization(o.id);
  } finally { forcedStatus.delete(`DELETE /v1/subscriptions/${o.sub}`); }
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === `/v1/subscriptions/${o.sub}`));
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 0, 'organization purged');
  assert.equal(await o.alive(), false, 'and its blobs');
});

test('purging an organization: any other Stripe failure keeps the organization and its blobs for the next run', async () => {
  const o = await purgeable('down');
  const { PurgeService } = await import('../retention/purge.service.js');
  const purge = h.app.get(PurgeService);
  for (const status of [500, 403]) {
    forcedStatus.set(`DELETE /v1/subscriptions/${o.sub}`, status);
    try {
      await assert.rejects(purge.deleteOrganization(o.id), /forced failure|Stripe/i, `Stripe ${status}`);
    } finally { forcedStatus.delete(`DELETE /v1/subscriptions/${o.sub}`); }
    assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 1, `Stripe ${status}: organization kept`);
    assert.equal(await o.alive(), true, `Stripe ${status}: nothing deleted before the subscription is cancelled`);
  }
  // Stripe is back: the retry completes.
  await purge.deleteOrganization(o.id);
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 0);
  assert.equal(await o.alive(), false);
});
// ---------------------------------------------------------------------------------------------------------------------
// Two hosted plans: catalog, checkout, change of plan / seats, seats of the organization, quotas, modules, concurrency.
// ---------------------------------------------------------------------------------------------------------------------

async function register(productKey: string, priceId: string) {
  await h.owner.query('INSERT INTO billing_prices (stripe_price_id, product_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [priceId, productKey]);
}
async function hostedOrg(label: string) {
  const c = new Client(h.base);
  const r = await c.req('POST', '/api/v1/auth/signup', { email: `b-${label}-${run}@e2e.test`, password: 'correct horse battery', organizationName: `b-${label}-${run}` });
  assert.equal(r.status, 201, r.text);
  const id = (await c.req('GET', '/api/v1/me')).json.currentOrganizationId as string;
  return { c, id, url: `/api/v1/organizations/${id}/billing`, cus: `cus_${id}`, sub: `sub_${label}_${run}` };
}
type Org = Awaited<ReturnType<typeof hostedOrg>>;

/**
 * A premium route to probe the gate through. The organization SSO setup is one when the commercial edition is loaded (400 once past the
 * guard, because the issuer is not https); the community edition has no premium route, so the gate's own answer stands in for it.
 */
async function ssoProbe(o: Org, body: unknown): Promise<{ status: number; json: any; text: string }> {
  if (await ssoLoaded()) return o.c.req('PUT', `/api/v1/organizations/${o.id}/sso`, body);
  const { MODULE_GATE } = await import('../modules/gate.js');
  try { await h.app.get<import('../modules/gate.js').ModuleGate>(MODULE_GATE).assert(o.id, 'sso'); return { status: 400, json: {}, text: '' }; }
  catch (e: any) { return { status: e.getStatus(), json: e.getResponse(), text: '' }; }
}
const evt = (sub: string, type = 'customer.subscription.updated') => ({ id: `evt_${randomUUID()}`, type, data: { object: { id: sub, object: 'subscription' } } });
/** Puts a live subscription at the fake Stripe for the organization and delivers the webhook. */
async function subscribe(o: Org, items: [string, number][], extra: Partial<FakeSub> = {}) {
  await h.owner.query('UPDATE organizations SET stripe_customer_id = $2 WHERE id = $1', [o.id, o.cus]);
  subs.set(o.sub, { id: o.sub, customer: o.cus, status: 'active', currency: 'eur', cancel_at_period_end: false, items: { data: items.map(([price, quantity]) => ({ id: `si_${++itemSeq}`, price: { id: price }, quantity, current_period_end: PERIOD_END })) }, ...extra });
  assert.equal((await webhook(evt(o.sub))).status, 200);
}
const bill = async (o: Org) => (await o.c.req('GET', o.url)).json;
const row = async (o: Org) => (await h.owner.query('SELECT billing_plan, billing_seats, billing_currency, retained_plan, retained_seats, retained_until, billing_status, cancel_at_period_end FROM organizations WHERE id = $1', [o.id])).rows[0];
const patch = (o: Org, body: object) => o.c.req('PATCH', `${o.url}/subscription`, body);
const checkout = (o: Org, body: object) => o.c.req('POST', `${o.url}/checkout`, body);
const updatesOf = (sub: string) => calls.filter((c) => c.method === 'POST' && c.path === `/v1/subscriptions/${sub}`);
const makeProject = (o: Org, name: string, extra: object = {}) => o.c.req('POST', '/api/v1/projects', { name, ...extra });
const invite = (o: Org, email: string) => o.c.req('POST', `/api/v1/organizations/${o.id}/invitations`, { email, role: 'member' });
// What the plans grant today (modules with code behind them); catalog.ts and entitlements.test.ts pin the full offer.
const PREMIUM_MODULES = [...PLAN_MODULES.premium] as string[];
const ALL_MODULES = [...PLAN_MODULES.enterprise] as string[];
const FREE_LIMITS = { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 524_288_000 };
const PREMIUM_LIMITS = { events_per_month: 1_000_000, replay_sessions_per_month: 2000, replay_bytes_per_month: 21_474_836_480 };
const ENTERPRISE_LIMITS = { events_per_month: 5_000_000, replay_sessions_per_month: 10_000, replay_bytes_per_month: 107_374_182_400 };
/** Adds members straight in the database (a seat is a membership): faster than the invitation round trip. */
async function addMembers(o: Org, n: number) {
  for (let i = 0; i < n; i++) {
    const u = (await h.owner.query(`INSERT INTO users (email, name, email_verified_at) VALUES ($1, 'm', now()) RETURNING id`, [`seat-${randomUUID()}@e2e.test`])).rows[0].id;
    await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [u, o.id]);
  }
}

test('catalog: public, the plans with prices read from Stripe, the default allowances, modules and project caps; yearly, tiered and archived prices are not sold', async () => {
  for (const [k, p] of [['premium', P.premiumEur], ['premium', P.premiumUsd], ['enterprise', P.enterpriseEur], ['premium', P.yearly], ['enterprise', P.tiered], ['enterprise', P.archived]] as const) await register(k, p);
  const r = await new Client(h.base).req('GET', '/api/v1/billing/catalog');
  assert.equal(r.status, 200, r.text);
  const c = r.json;
  assert.equal(c.enabled, true);
  assert.deepEqual(c.currencies, ['eur', 'usd']);
  assert.equal(c.defaultCurrency, 'eur');
  assert.deepEqual(c.plans.map((p: { key: string }) => p.key), ['free', 'premium', 'enterprise'], 'Starter has no price yet: not shown');
  const [free, premium, enterprise] = c.plans;
  assert.deepEqual({ ...free, name: undefined }, { key: 'free', name: undefined, prices: {}, limits: FREE_LIMITS, modules: [], upcoming: [], projects: 1 });
  assert.deepEqual(premium.upcoming, [...PLAN_UPCOMING.premium], 'sold but not shipped: listed apart, never granted');
  assert.deepEqual(enterprise.upcoming, [...PLAN_UPCOMING.enterprise]);
  for (const m of premium.upcoming) assert.ok(!premium.modules.includes(m));
  assert.deepEqual(premium.prices, { eur: { unitAmount: 1999, interval: 'month' }, usd: { unitAmount: 2199, interval: 'month' } });
  assert.deepEqual(premium.limits, PREMIUM_LIMITS);
  assert.deepEqual(premium.modules, PREMIUM_MODULES);
  assert.equal(premium.projects, null);
  assert.deepEqual(enterprise.prices, { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 } }, 'no price in usd: left out, not invented');
  assert.deepEqual(enterprise.limits, ENTERPRISE_LIMITS);
  assert.deepEqual(enterprise.modules, ALL_MODULES);
  assert.equal(enterprise.projects, null);
  assert.ok(premium.name && enterprise.name);
  assert.ok(!('project' in c) && !('free' in c), 'the old per-project fields are gone');
  const stored = (await h.owner.query('SELECT active FROM billing_prices WHERE stripe_price_id = ANY($1)', [[P.yearly, P.tiered, P.archived]])).rows;
  assert.ok(stored.every((s: { active: boolean }) => !s.active));
});

test('catalog: a Stripe outage keeps the stored prices and does not break the public endpoint; a stale price is refreshed in the background', async () => {
  await register('premium', P.extraEur);
  forcedStatus.set(`GET /v1/prices/${P.extraEur}`, 500);
  try {
    const r = await new Client(h.base).req('GET', '/api/v1/billing/catalog');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.plans[1].prices.eur, { unitAmount: 1999, interval: 'month' }, 'the price never read is left out, the others stay');
  } finally { forcedStatus.delete(`GET /v1/prices/${P.extraEur}`); }
  await h.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = $1', [P.extraEur]);
  (h.app.get((await import('../billing/billing.service.js')).BillingService) as unknown as { lastPriceFailure: number }).lastPriceFailure = 0; // the back-off after the outage above
  (fakePrices.get(P.enterpriseEur) as { unit_amount: number }).unit_amount = 1599;
  await h.owner.query(`UPDATE billing_prices SET refreshed_at = now() - interval '2 hours' WHERE stripe_price_id = $1`, [P.enterpriseEur]);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/billing/catalog')).status, 200);
  let amount = 0;
  for (let i = 0; i < 40 && amount !== 1599; i++) {
    await new Promise((r) => setTimeout(r, 100));
    amount = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.plans[2].prices.eur?.unitAmount;
  }
  assert.equal(amount, 1599, 'the new amount comes from Stripe, nothing typed in');
  (fakePrices.get(P.enterpriseEur) as { unit_amount: number }).unit_amount = 1499;
  await h.owner.query(`UPDATE billing_prices SET refreshed_at = NULL WHERE stripe_price_id = $1`, [P.enterpriseEur]);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.plans[2].prices.eur.unitAmount, 1499);
});

test('operator: allowances per plan are tunable in the database, validated, and reach the catalog at once; only the sold plans take prices', async () => {
  assert.equal((await new Client(h.base).req('PATCH', '/api/v1/operator/billing/settings', {})).status, 401);
  assert.equal((await owner.req('PATCH', '/api/v1/operator/billing/settings', {})).status, 403, 'not an operator');
  for (const bad of [{ freeLimits: { bogus: 1 } }, { freeLimits: { events_per_month: -1 } }, { starterLimits: { projects: 9 } }, { starterLimits: { events_per_month: -5 } }, { premiumLimits: { events_per_month: 1.5 } }, { enterpriseLimits: { events_per_month: 'x' } }, { defaultCurrency: 'euro' }]) {
    assert.equal((await operator.req('PATCH', '/api/v1/operator/billing/settings', bad)).status, 400, JSON.stringify(bad));
  }
  const before = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.plans;
  try {
    const r = await operator.req('PATCH', '/api/v1/operator/billing/settings', { freeLimits: { events_per_month: 777 }, premiumLimits: { events_per_month: 8888 }, enterpriseLimits: { replay_sessions_per_month: 12 }, defaultCurrency: 'USD' });
    assert.equal(r.status, 200, r.text);
    const c = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json;
    assert.deepEqual(c.plans.map((p: { limits: unknown }) => p.limits), [{ events_per_month: 777 }, { events_per_month: 8888 }, { replay_sessions_per_month: 12 }], 'an absent key is unlimited');
    assert.equal(c.defaultCurrency, 'usd');
    const o = await hostedOrg('tune');
    assert.equal((await bill(o)).limits.events_per_month, 777);
    assert.equal((await bill(o)).limits.replay_sessions_per_month, undefined, 'unlimited');
  } finally {
    await operator.req('PATCH', '/api/v1/operator/billing/settings', { freeLimits: before[0].limits, premiumLimits: before[1].limits, enterpriseLimits: before[2].limits, defaultCurrency: 'eur' });
  }
  for (const productKey of ['nope', 'project', 'sso']) {
    assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey, stripePriceId: 'price_x1' })).status, 400, productKey);
  }
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'premium', stripePriceId: P.premiumEur })).status, 409, 'already registered');
  assert.equal((await operator.req('DELETE', '/api/v1/operator/billing/prices/price_ghost')).status, 404);
  const listed = (await operator.req('GET', '/api/v1/operator/billing')).json;
  assert.deepEqual(listed.products.filter((p: { active: boolean }) => p.active).map((p: { key: string }) => p.key), ['starter', 'premium', 'enterprise'], 'the old project and module products are off for sale');
});

test('free organization: 1 project, the free allowance, no module, no subscription', async () => {
  const o = await hostedOrg('free');
  const b = await bill(o);
  assert.equal(b.billingPlan, 'free');
  assert.deepEqual(b.modules, []);
  assert.equal(b.seats, null);
  assert.equal(b.minSeats, 3);
  assert.equal(b.members, 1);
  assert.equal(b.currency, 'eur');
  assert.deepEqual(b.limits, FREE_LIMITS);
  assert.equal(b.usage.projects, 0);
  assert.equal(b.pendingChange, null);
  assert.ok(Array.isArray(b.plans) && b.enabled === true && 'status' in b && 'currentPeriodEnd' in b && 'cancelAtPeriodEnd' in b && 'hasCustomer' in b, 'existing fields kept');
  assert.equal((await makeProject(o, 'one')).status, 201);
  const second = await makeProject(o, 'two');
  assert.equal(second.status, 429);
  assert.match(second.json.message, /Project limit reached \(1\): choose a larger plan/);
  assert.equal((await bill(o)).usage.projects, 1);
});

test('checkout: refuses a missing or unknown plan, a currency without price, fewer than 3 seats, fewer seats than members, absurd seats; nothing reaches Stripe', async () => {
  const o = await hostedOrg('chk');
  await addMembers(o, 3); // 4 members
  const n0 = calls.length;
  const bad: [object, number, RegExp?][] = [
    [{}, 400], [{ plan: 'platinum' }, 400], [{ plan: 'free' }, 400], [{ planId: 'not-a-uuid' }, 400],
    [{ plan: 'premium', currency: 'jpy' }, 400, /not offered/], [{ plan: 'premium', currency: 'eu' }, 400],
    [{ plan: 'enterprise', currency: 'usd', seats: 5 }, 400, /no price in usd/],
    [{ plan: 'enterprise', seats: 2 }, 400, /at least 3 seats/], [{ plan: 'enterprise', seats: 0 }, 400], [{ plan: 'enterprise', seats: -4 }, 400], [{ plan: 'enterprise', seats: 2.5 }, 400],
    [{ plan: 'enterprise', seats: 10_001 }, 400], [{ plan: 'enterprise', seats: 3 }, 409, /4 members/],
  ];
  for (const [body, status, msg] of bad) {
    const r = await checkout(o, body);
    assert.equal(r.status, status, `${JSON.stringify(body)}: ${r.text}`);
    if (msg) assert.match(r.text, msg);
  }
  assert.equal(calls.length, n0, 'no Stripe request');
});

test('checkout: Premium is one line of quantity 1; Enterprise takes the seats asked, or the members with a floor of 3; the currency follows the catalog', async () => {
  const o = await hostedOrg('chk2');
  const last = () => calls.filter((c) => c.path === '/v1/checkout/sessions').at(-1)!.body;
  let r = await checkout(o, { plan: 'premium', seats: 9 });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.url, 'https://checkout.stripe.test/s');
  assert.equal(last().get('line_items[0][price]'), P.premiumEur);
  assert.equal(last().get('line_items[0][quantity]'), '1', 'Premium is not per seat: the seats are ignored');
  assert.equal(last().get('client_reference_id'), o.id);
  await checkout(o, { plan: 'premium', currency: 'USD' });
  assert.equal(last().get('line_items[0][price]'), P.premiumUsd);
  r = await checkout(o, { plan: 'enterprise' });
  assert.equal(r.status, 201, r.text);
  assert.equal(last().get('line_items[0][price]'), P.enterpriseEur);
  assert.equal(last().get('line_items[0][quantity]'), '3', '1 member: the minimum of 3 seats');
  await addMembers(o, 4); // 5 members
  await checkout(o, { plan: 'enterprise' });
  assert.equal(last().get('line_items[0][quantity]'), '5', 'default = the members');
  await checkout(o, { plan: 'enterprise', seats: 12 });
  assert.equal(last().get('line_items[0][quantity]'), '12');
  assert.equal((await h.owner.query('SELECT action FROM audit_log WHERE organization_id = $1 AND action = $2', [o.id, 'billing.checkout'])).rowCount, 5);
});

test('webhook after checkout: Premium grants projects, 3 modules and the Premium allowance; Enterprise adds sso and the audit log, per-seat, with its own allowance', async () => {
  const o = await hostedOrg('grant');
  await subscribe(o, [[P.premiumEur, 1]]);
  let b = await bill(o);
  assert.equal(b.billingPlan, 'premium');
  assert.deepEqual(b.modules, PREMIUM_MODULES);
  assert.equal(b.seats, null);
  assert.deepEqual(b.limits, PREMIUM_LIMITS);
  assert.equal(b.currency, 'eur');
  for (let i = 0; i < 3; i++) assert.equal((await makeProject(o, `p${i}`)).status, 201, 'unlimited projects');
  await subscribe(o, [[P.enterpriseEur, 6]]);
  b = await bill(o);
  assert.equal(b.billingPlan, 'enterprise');
  assert.deepEqual(b.modules, ALL_MODULES);
  assert.equal(b.seats, 6);
  assert.deepEqual(b.limits, ENTERPRISE_LIMITS);
  assert.deepEqual(await row(o), { ...(await row(o)), billing_plan: 'enterprise', billing_seats: 6, retained_plan: null, retained_until: null });
});

test('change: Premium to Enterprise is invoiced now and entitled at once; the plan line is changed in place, never duplicated', async () => {
  const o = await hostedOrg('up');
  await subscribe(o, [[P.premiumEur, 1]]);
  const n0 = updatesOf(o.sub).length;
  let r = await patch(o, { plan: 'enterprise', seats: 2 });
  assert.equal(r.status, 400, 'a minimum of 3 seats is enforced by the server');
  r = await patch(o, { plan: 'enterprise', currency: 'usd', seats: 4 });
  assert.equal(r.status, 409, 'the subscription currency cannot change');
  assert.equal(updatesOf(o.sub).length, n0);
  r = await patch(o, { plan: 'enterprise', seats: 4 });
  assert.equal(r.status, 200, r.text);
  const u = updatesOf(o.sub).at(-1)!.body;
  assert.equal(u.get('proration_behavior'), 'always_invoice');
  assert.equal(u.get('payment_behavior'), 'pending_if_incomplete', 'granted only once paid');
  assert.equal(u.get('expand[0]'), 'latest_invoice');
  assert.equal(u.get('items[0][price]'), P.enterpriseEur);
  assert.equal(u.get('items[0][quantity]'), '4');
  assert.equal(subs.get(o.sub)!.items.data.length, 1);
  const b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', 4, null]);
  assert.deepEqual(b.modules, ALL_MODULES);
});

test('change: Enterprise to Premium changes Stripe at once without credit, but the organization keeps Enterprise (sso, seats, allowance) until the period end; then Premium', async () => {
  const o = await hostedOrg('down');
  await subscribe(o, [[P.enterpriseEur, 5]]);
  const r = await patch(o, { plan: 'premium' });
  assert.equal(r.status, 200, r.text);
  const u = updatesOf(o.sub).at(-1)!.body;
  assert.equal(u.get('proration_behavior'), 'none');
  assert.equal(u.get('items[0][price]'), P.premiumEur);
  assert.equal(u.get('items[0][quantity]'), '1');
  assert.equal(subs.get(o.sub)!.items.data.length, 1);
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats], ['enterprise', 5], 'what was paid for stays until the period end');
  assert.deepEqual(b.modules, ALL_MODULES);
  assert.deepEqual(b.limits, ENTERPRISE_LIMITS);
  assert.deepEqual(b.pendingChange, { plan: 'premium', seats: null, effectiveAt: new Date(PERIOD_END * 1000).toISOString() });
  assert.deepEqual(await row(o), { ...(await row(o)), billing_plan: 'premium', retained_plan: 'enterprise', retained_seats: 5 });
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  b = await bill(o);
  assert.equal(b.billingPlan, 'premium', 'period over');
  assert.deepEqual(b.modules, PREMIUM_MODULES);
  assert.deepEqual(b.limits, PREMIUM_LIMITS);
  assert.equal(b.pendingChange, null);
  // and back to Enterprise within the same period never lowers what is paid now
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200);
  assert.deepEqual([(await bill(o)).billingPlan, (await bill(o)).seats], ['enterprise', 3]);
});

test('change: seats go up at once (invoiced), go down at the period end, never below 3 nor below the members; a change that moves nothing calls nothing', async () => {
  const o = await hostedOrg('seats');
  await subscribe(o, [[P.enterpriseEur, 6]]);
  await addMembers(o, 3); // 4 members
  const n0 = updatesOf(o.sub).length;
  assert.equal((await patch(o, { plan: 'enterprise', seats: 6 })).status, 200);
  assert.equal(updatesOf(o.sub).length, n0, 'same plan, same seats: nothing sent to Stripe');
  assert.equal((await patch(o, { plan: 'enterprise', seats: 2 })).status, 400);
  const below = await patch(o, { plan: 'enterprise', seats: 3 });
  assert.equal(below.status, 409, 'fewer seats than the 4 members');
  assert.match(below.text, /4 members/);
  assert.equal(updatesOf(o.sub).length, n0);
  assert.equal((await patch(o, { plan: 'enterprise', seats: 8 })).status, 200);
  assert.equal(updatesOf(o.sub).at(-1)!.body.get('proration_behavior'), 'always_invoice');
  assert.equal((await bill(o)).seats, 8);
  assert.equal((await patch(o, { plan: 'enterprise', seats: 4 })).status, 200);
  assert.equal(updatesOf(o.sub).at(-1)!.body.get('proration_behavior'), 'none');
  let b = await bill(o);
  assert.equal(b.seats, 8, 'the 8 paid seats last until the period end');
  assert.deepEqual(b.pendingChange, { plan: 'enterprise', seats: 4, effectiveAt: new Date(PERIOD_END * 1000).toISOString() });
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  b = await bill(o);
  assert.equal(b.seats, 4);
  // decrease, then increase back within the period: never below what is paid now
  await h.owner.query(`UPDATE organizations SET retained_until = NULL, retained_plan = NULL, retained_seats = 0 WHERE id = $1`, [o.id]);
  assert.equal((await patch(o, { plan: 'enterprise', seats: 5 })).status, 200);
  assert.equal((await bill(o)).seats, 5);
});

test('seats: eight invitations sent at once for the two free seats create exactly two (the check and the insert share a lock)', async () => {
  const o = await hostedOrg('raceinv');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  const res = await Promise.all(Array.from({ length: 8 }, (_, i) => invite(o, `race${i}-${run}@e2e.test`)));
  assert.equal(res.filter((r) => r.status === 201).length, 2, res.map((r) => r.status).join());
  assert.equal(res.filter((r) => r.status === 402).length, 6);
  assert.equal((await h.owner.query('SELECT 1 FROM invitations WHERE organization_id = $1', [o.id])).rowCount, 2);
  // Deterministic proof of the lock: while another transaction holds the billing lock of the organization, an invitation waits (writes nothing),
  // then goes through once the lock is released. Without the lock the request would answer at once.
  await h.owner.query('DELETE FROM invitations WHERE organization_id = $1', [o.id]);
  const holder = new pg.Client({ connectionString: process.env.DATABASE_MIGRATE_URL });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sheeptrack.billing.${o.id}`]);
    let settled = false;
    const pending = invite(o, `held-${run}@e2e.test`).then((r) => { settled = true; return r; });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(settled, false, 'the invitation waits for the billing lock');
    assert.equal((await h.owner.query('SELECT 1 FROM invitations WHERE organization_id = $1', [o.id])).rowCount, 0);
    await holder.query('COMMIT');
    assert.equal((await pending).status, 201);
  } finally { await holder.end(); }
});

test('invitations: a mail failure leaves no row and holds no seat; inviting the same address again refreshes the invitation', async () => {
  const { MailerService } = await import('../core/mailer.service.js');
  const mailer = h.app.get(MailerService, { strict: false });
  const orig = mailer.send;
  const o = await hostedOrg('mailfail');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  await addMembers(o, 1); // 2 of 3 seats
  const count = async () => (await h.owner.query('SELECT 1 FROM invitations WHERE organization_id = $1', [o.id])).rowCount;
  const sent: string[] = [];
  try {
    mailer.send = async () => { throw new Error('smtp down'); };
    const failed = await invite(o, `mf-${run}@e2e.test`);
    assert.equal(failed.status, 502, failed.text);
    assert.equal(await count(), 0, 'the row is removed');
    assert.equal((await bill(o)).invitations, 0, 'no seat is held');
    mailer.send = async (_to: string, _s: string, text: string) => { sent.push(text); };
    const ok = await invite(o, `mf-${run}@e2e.test`);
    assert.equal(ok.status, 201, ok.text);
    // Same address again (and in another case): one row, a new link, even though the organization is full.
    const again = await invite(o, `MF-${run}@e2e.test`);
    assert.equal(again.status, 201, again.text);
    assert.equal(again.json.id, ok.json.id);
    assert.equal(await count(), 1);
    assert.notEqual(sent[0], sent[1]);
    // A mail failure on a refresh restores the previous link.
    const before = (await h.owner.query('SELECT token_hash, expires_at FROM invitations WHERE id = $1', [ok.json.id])).rows[0];
    mailer.send = async () => { throw new Error('smtp down'); };
    assert.equal((await invite(o, `mf-${run}@e2e.test`)).status, 502);
    assert.deepEqual((await h.owner.query('SELECT token_hash, expires_at FROM invitations WHERE id = $1', [ok.json.id])).rows[0], before);
    // Resend: failure restores, success replaces.
    assert.equal((await o.c.req('POST', `/api/v1/organizations/${o.id}/invitations/${ok.json.id}/resend`)).status, 502);
    assert.deepEqual((await h.owner.query('SELECT token_hash, expires_at FROM invitations WHERE id = $1', [ok.json.id])).rows[0], before);
  } finally { mailer.send = orig; }
});

test('invitations: resending an expired invitation needs a free seat (402 before any mail); an open one is resent without a new seat', async () => {
  const { MailerService } = await import('../core/mailer.service.js');
  const mailer = h.app.get(MailerService, { strict: false });
  const orig = mailer.send;
  let mails = 0;
  mailer.send = async () => { mails++; };
  try {
    const o = await hostedOrg('resendseat');
    await subscribe(o, [[P.enterpriseEur, 3]]);
    await addMembers(o, 1);
    const inv = await invite(o, `rs-${run}@e2e.test`);
    assert.equal(inv.status, 201, inv.text);
    const resend = () => o.c.req('POST', `/api/v1/organizations/${o.id}/invitations/${inv.json.id}/resend`);
    assert.equal((await resend()).status, 200, 'open invitation: its own seat');
    // It expires, another member takes the seat: reviving it is refused.
    await h.owner.query("UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id = $1", [inv.json.id]);
    await addMembers(o, 1);
    mails = 0;
    const refused = await resend();
    assert.equal(refused.status, 402, refused.text);
    assert.equal(refused.json.error, 'seats_exhausted');
    assert.equal(mails, 0);
    assert.equal((await h.owner.query('SELECT expires_at < now() AS expired FROM invitations WHERE id = $1', [inv.json.id])).rows[0].expired, true, 'still expired');
    // More seats: it can be revived.
    assert.equal((await patch(o, { plan: 'enterprise', seats: 4 })).status, 200);
    assert.equal((await resend()).status, 200);
    assert.equal(mails, 1);
  } finally { mailer.send = orig; }
});

test('seats: Enterprise refuses a new member (invitation, acceptance, SSO) beyond the paid seats with a 402 seats_exhausted; raising the seats lifts it; Premium and free have no seat cap', async () => {
  const o = await hostedOrg('cap');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  await addMembers(o, 1); // 2 members of 3
  const first = await invite(o, `a-${run}@e2e.test`);
  assert.equal(first.status, 201, first.text);
  assert.equal((await bill(o)).invitations, 1);
  const refused = await invite(o, `b-${run}@e2e.test`);
  assert.equal(refused.status, 402, 'the open invitation holds the third seat');
  assert.equal(refused.json.error, 'seats_exhausted');
  assert.equal(refused.json.seats, 3);
  assert.match(refused.json.message, /billing page/);
  assert.equal((await h.owner.query('SELECT 1 FROM invitations WHERE organization_id = $1', [o.id])).rowCount, 1, 'nothing was created');
  // revoking the invitation frees the seat
  assert.equal((await o.c.req('DELETE', `/api/v1/organizations/${o.id}/invitations/${first.json.id}`)).status, 204);
  assert.equal((await invite(o, `b-${run}@e2e.test`)).status, 201);
  // a member who got in meanwhile (full organization) takes the seat: the invitation cannot be accepted, and stays valid
  await addMembers(o, 1);
  const { sha256 } = await import('../core/crypto.js');
  const inv = (await h.owner.query('SELECT id FROM invitations WHERE organization_id = $1', [o.id])).rows[0].id;
  await h.owner.query('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256('tok-seat-accept-' + run), inv]);
  const guest = new Client(h.base);
  const acc = await guest.req('POST', '/api/v1/invitations/accept', { token: 'tok-seat-accept-' + run, password: 'another long password', name: 'G' });
  assert.equal(acc.status, 402, acc.text);
  assert.equal(acc.json.error, 'seats_exhausted');
  assert.equal((await h.owner.query('SELECT accepted_at FROM invitations WHERE id = $1', [inv])).rows[0].accepted_at, null, 'the token is not used up');
  // more seats: the same invitation now goes through
  assert.equal((await patch(o, { plan: 'enterprise', seats: 4 })).status, 200);
  assert.equal((await guest.req('POST', '/api/v1/invitations/accept', { token: 'tok-seat-accept-' + run, password: 'another long password', name: 'G' })).status, 200);
  assert.equal((await bill(o)).members, 4);
  // no cap on Premium
  const p = await hostedOrg('nocap');
  await subscribe(p, [[P.premiumEur, 1]]);
  await addMembers(p, 5);
  assert.equal((await invite(p, `c-${run}@e2e.test`)).status, 201);
  const f = await hostedOrg('nocapfree');
  await addMembers(f, 5);
  assert.equal((await invite(f, `d-${run}@e2e.test`)).status, 201);
});

test('cancel at the period end keeps every right until the end; resuming works from the page; past_due keeps the plan, canceled and unpaid drop it', async () => {
  const o = await hostedOrg('cancel');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  subs.get(o.sub)!.cancel_at_period_end = true; // cancelled from the Stripe portal
  assert.equal((await webhook(evt(o.sub))).status, 200);
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.cancelAtPeriodEnd, b.modules.includes('sso')], ['enterprise', true, true]);
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200, 'resuming: even with nothing else to change');
  assert.equal(updatesOf(o.sub).at(-1)!.body.get('cancel_at_period_end'), 'false');
  assert.equal(subs.get(o.sub)!.cancel_at_period_end, false);
  assert.equal((await bill(o)).cancelAtPeriodEnd, false);
  for (const status of ['past_due', 'trialing']) {
    subs.get(o.sub)!.status = status;
    await webhook(evt(o.sub));
    assert.equal((await bill(o)).billingPlan, 'enterprise', status);
  }
  for (const status of ['unpaid', 'incomplete_expired', 'canceled']) {
    subs.get(o.sub)!.status = status;
    await webhook(evt(o.sub, status === 'canceled' ? 'customer.subscription.deleted' : undefined));
    b = await bill(o);
    assert.deepEqual([b.billingPlan, b.modules, b.seats, b.limits.events_per_month], ['free', [], null, 50_000], status);
  }
  assert.equal((await patch(o, { plan: 'premium' })).status, 409, 'no live subscription: subscribe first');
});

test('an old subscription (paid projects and modules) keeps what it had: Premium, or Enterprise without seat cap when it holds sso; changing the plan replaces the old lines', async () => {
  const o = await hostedOrg('legacy');
  for (const [k, p] of [['project', P.projectEur], ['sso', P.ssoEur], ['ai_replay', P.aiEur]] as const) await register(k, p); // the old products, off for sale, keep their prices
  await subscribe(o, [[P.projectEur, 3], [P.aiEur, 1]]);
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats], ['premium', null], 'the old ai_replay line is Premium, not Enterprise');
  assert.deepEqual(b.modules, PREMIUM_MODULES, 'the modules of Premium, ai_replay included');
  assert.ok(b.modules.includes('ai_replay'));
  await subscribe(o, [[P.projectEur, 3], [P.ssoEur, 1]]);
  b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats], ['enterprise', null], 'sso = Enterprise, no seat cap on an old subscription');
  assert.equal((await invite(o, `l-${run}@e2e.test`)).status, 201);
  const r = await patch(o, { plan: 'premium' });
  assert.equal(r.status, 200, r.text);
  const u = updatesOf(o.sub).at(-1)!.body;
  assert.equal(u.get('items[0][price]'), P.premiumEur);
  assert.equal(u.get('proration_behavior'), 'none', 'a lower plan than the old Enterprise lines: no credit, no charge, the rights stay');
  assert.equal(u.get('payment_behavior'), null);
  assert.equal(subs.get(o.sub)!.items.data.length, 1, 'the old lines are gone');
  assert.equal(subs.get(o.sub)!.items.data[0].price.id, P.premiumEur);
  b = await bill(o);
  assert.equal(b.billingPlan, 'enterprise', 'the old Enterprise rights last until the period end');
  assert.equal(b.pendingChange?.plan, 'premium');
});

test('lines Stripe sends that match nothing in the catalog grant nothing; a plan-less unknown subscription falls back to the free offer', async () => {
  const o = await hostedOrg('unk');
  await subscribe(o, [[P.unknown, 1]]);
  const b = await bill(o);
  assert.equal(b.billingPlan, 'free');
  assert.deepEqual(b.modules, []);
  await subscribe(o, [[P.unknown, 1], [P.premiumEur, 1]]);
  assert.equal((await bill(o)).billingPlan, 'premium', 'the known line grants, the unknown one adds nothing');
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200);
  assert.ok(subs.get(o.sub)!.items.data.some((i) => i.price.id === P.unknown), 'an unknown line is left untouched by a change');
});

test('change: Stripe refusing the payment is a 402, any other Stripe failure a 502, and the local state does not move', async () => {
  const o = await hostedOrg('fail');
  await subscribe(o, [[P.premiumEur, 1]]);
  forcedStatus.set(`POST /v1/subscriptions/${o.sub}`, 402);
  try {
    const r = await patch(o, { plan: 'enterprise', seats: 3 });
    assert.equal(r.status, 402, r.text);
    forcedStatus.set(`POST /v1/subscriptions/${o.sub}`, 500);
    assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 502);
  } finally { forcedStatus.delete(`POST /v1/subscriptions/${o.sub}`); }
  assert.equal((await bill(o)).billingPlan, 'premium');
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200, 'works again once Stripe does');
});

test('only the owner changes the subscription: an API key, a member and an anonymous caller are refused before Stripe', async () => {
  const o = await hostedOrg('perm');
  await subscribe(o, [[P.premiumEur, 1]]);
  const project = (await makeProject(o, 'k')).json.id as string;
  const key = (await o.c.req('POST', `/api/v1/projects/${project}/api-keys`, { name: 'all', scopes: ['read', 'write'] })).json.secret as string;
  const bearer = new Client(h.base, { authorization: `Bearer ${key}` });
  const n0 = calls.length;
  for (const body of [{ plan: 'enterprise', seats: 5 }]) {
    const r = await bearer.req('PATCH', `${o.url}/subscription`, body);
    assert.ok(r.status === 403 || r.status === 404, `${r.status} ${r.text}`);
    assert.equal((await new Client(h.base).req('PATCH', `${o.url}/subscription`, body)).status, 401);
    assert.ok([403, 404].includes((await owner.req('PATCH', `${o.url}/subscription`, body)).status), 'another organization\'s owner');
    assert.ok([403, 404].includes((await bearer.req('POST', `${o.url}/checkout`, { plan: 'premium' })).status));
  }
  assert.equal(calls.length, n0);
  assert.equal((await bill(o)).billingPlan, 'premium');
});

test('concurrent webhooks and changes are serialized per organization and end on the Stripe state', async () => {
  const o = await hostedOrg('race');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  getDelayMs = 25;
  try {
    const item = () => subs.get(o.sub)!.items.data[0];
    const burst = [1, 2, 3, 4, 5, 6].map(async (i) => {
      if (i === 3) item().quantity = 5;
      if (i === 5) item().quantity = 7;
      return webhook(evt(o.sub));
    });
    assert.ok((await Promise.all(burst)).every((r) => r.status === 200));
    await webhook(evt(o.sub)); // settles on the final Stripe state
    assert.equal((await row(o)).billing_seats, 7);
    // two changes and a webhook at the same time: one after the other, never interleaved
    const [a, b, w] = await Promise.all([patch(o, { plan: 'enterprise', seats: 9 }), patch(o, { plan: 'enterprise', seats: 11 }), webhook(evt(o.sub))]);
    assert.ok([a.status, b.status].every((s) => s === 200), `${a.text} ${b.text}`);
    assert.equal(w.status, 200);
    const finalQty = subs.get(o.sub)!.items.data[0].quantity;
    assert.ok(finalQty === 9 || finalQty === 11);
    assert.equal(subs.get(o.sub)!.items.data.length, 1, 'the line was updated, never duplicated');
    assert.equal((await row(o)).billing_seats, finalQty, 'the mirror equals Stripe');
    // deleted + updated racing: the cancellation wins whatever the arrival order
    subs.get(o.sub)!.status = 'canceled';
    const end = await Promise.all([webhook(evt(o.sub)), webhook(evt(o.sub, 'customer.subscription.deleted')), webhook(evt(o.sub))]);
    assert.ok(end.every((r) => r.status === 200));
    const fin = await row(o);
    assert.deepEqual([fin.billing_status, fin.billing_plan, fin.billing_seats], ['canceled', 'free', 0]);
  } finally { getDelayMs = 0; }
});

test('organization deletion cancels a subscription at Stripe first, whatever its lines and its pending end', async () => {
  const o = await hostedOrg('purge');
  await subscribe(o, [[P.enterpriseEur, 3]], { cancel_at_period_end: true });
  const { PurgeService } = await import('../retention/purge.service.js');
  assert.equal((await o.c.req('POST', `/api/v1/organizations/${o.id}/deletion`, { graceDays: 1 })).status, 200, 'a subscription that already ends is not renewing: deletion can be scheduled');
  await h.app.get(PurgeService).deleteOrganization(o.id);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === `/v1/subscriptions/${o.sub}`));
  assert.equal(subs.get(o.sub)!.status, 'canceled');
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 0);
});

test('modules: the gate answers 402 module_required through HTTP; Premium opens extended_replay, s3_export and ai_replay but not sso; Enterprise opens sso; it follows past_due, cancel and a downgrade', async () => {
  const o = await hostedOrg('mod');
  const { MODULE_GATE } = await import('../modules/gate.js');
  const gate = h.app.get<import('../modules/gate.js').ModuleGate>(MODULE_GATE);
  const body = { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' }; // refused later (https): 400 proves the guard let the call through
  const sso = () => ssoProbe(o, body);
  const refused = { statusCode: 402, error: 'module_required', module: 'sso', message: 'The "sso" module is not part of this plan or licence' };
  const none = await sso();
  assert.equal(none.status, 402, none.text);
  assert.deepEqual(none.json, refused);
  await subscribe(o, [[P.premiumEur, 1]]);
  assert.deepEqual((await sso()).json, refused, 'Premium has no sso');
  assert.equal(await gate.has(o.id, 'extended_replay'), true);
  assert.equal(await gate.has(o.id, 'ai_replay'), true, 'AI summaries ship with Premium');
  assert.equal(await gate.has(o.id, 's3_export'), true);
  assert.equal(await gate.has(o.id, 'audit_log_advanced'), false);
  await assert.rejects(gate.assert(o.id, 'sso'), (e: any) => e.getStatus() === 402 && e.getResponse().error === 'module_required' && e.getResponse().module === 'sso');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  assert.equal((await sso()).status, 400);
  assert.equal(await gate.has(o.id, 'audit_log_advanced'), true);
  assert.equal(await gate.has(randomUUID(), 'sso'), false, 'unknown organization');
  assert.equal(await gate.has(null, 'sso'), false, 'no organization: only a licence could grant');
  subs.get(o.sub)!.status = 'past_due';
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await sso()).status, 400, 'past_due keeps the module');
  subs.get(o.sub)!.status = 'active';
  subs.get(o.sub)!.cancel_at_period_end = true;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await sso()).status, 400, 'cancel at period end: the paid period is honoured');
  subs.get(o.sub)!.status = 'canceled';
  assert.equal((await webhook(evt(o.sub, 'customer.subscription.deleted'))).status, 200);
  assert.deepEqual((await sso()).json, refused, 'subscription over');
});

test('modules: sso stays after a downgrade to Premium until the period end, then answers 402; concurrent requests during a webhook never see a 5xx or a mix', async () => {
  const o = await hostedOrg('modrm');
  const sso = () => ssoProbe(o, { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' });
  await subscribe(o, [[P.enterpriseEur, 3]]);
  subs.get(o.sub)!.items.data[0].price.id = P.premiumEur;
  subs.get(o.sub)!.items.data[0].quantity = 1;
  const burst = await Promise.all([...Array.from({ length: 10 }, () => sso()), webhook(evt(o.sub)), ...Array.from({ length: 10 }, () => sso())]);
  const codes = burst.map((r) => r.status);
  assert.ok(codes.every((c) => c === 200 || c === 400 || c === 402), `unexpected statuses ${codes}`);
  assert.equal((await sso()).status, 400, 'retained until the period end');
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  assert.equal((await sso()).status, 402, 'period over');
});

test('ingestion quotas follow the plan: free allowance, then the Premium allowance (set in the database)', async () => {
  const o = await hostedOrg('ing');
  const project = (await makeProject(o, 'p', { allowedOrigins: ['https://shop.example.com'] })).json;
  await h.owner.query(`UPDATE billing_settings SET free_limits = '{"events_per_month": 3}', premium_limits = '{"events_per_month": 5}' WHERE id = 'default'`);
  const { EntitlementsService } = await import('../billing/entitlements.service.js');
  h.app.get(EntitlementsService).invalidate();
  try {
    const send = async (n: number) => new Client(h.base, { origin: 'https://shop.example.com' }).req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: new Date().toISOString(), batch: Array.from({ length: n }, (_, i) => ({ id: uuid7(), event: '$pageview', ts: new Date().toISOString(), distinct_id: `d${i}` })) });
    assert.equal((await send(1)).status < 300, true);
    const usage = h.app.get((await import('../core/usage.service.js')).UsageService);
    usage.add(o.id, 'events', 3);
    assert.equal((await send(1)).status, 429, 'free allowance (3) reached');
    // Premium lifts the allowance to 5 (the ingestion cache keeps a project context 30 s: read the limits through the status)
    await subscribe(o, [[P.premiumEur, 1]]);
    assert.equal((await bill(o)).limits.events_per_month, 5);
  } finally {
    await h.owner.query(`UPDATE billing_settings SET free_limits = '${JSON.stringify(FREE_LIMITS)}', premium_limits = '${JSON.stringify(PREMIUM_LIMITS)}' WHERE id = 'default'`);
    h.app.get(EntitlementsService).invalidate();
  }
});

test('checkout: concurrent requests leave one open session; a later one expires the earlier ones; a pending or active subscription, or a scheduled deletion, refuses a new session', async () => {
  const o = await hostedOrg('twice');
  const open = () => sessions.filter((s) => s.customer === o.cus && s.status === 'open').length;
  const before = calls.filter((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions').length;
  const burst = await Promise.all([1, 2, 3, 4].map(() => checkout(o, { plan: 'premium', currency: 'eur' })));
  assert.ok(burst.every((r) => r.status === 201), burst.map((r) => r.text).join());
  assert.equal(calls.filter((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions').length - before, 4);
  assert.equal(open(), 1, 'only the newest unpaid session can still be paid');
  assert.equal((await checkout(o, { plan: 'enterprise', seats: 5 })).status, 201);
  assert.equal(open(), 1);
  // a pending payment and an active subscription refuse a new session
  subs.set(o.sub, { id: o.sub, customer: o.cus, status: 'incomplete', currency: 'eur', cancel_at_period_end: false, items: { data: [{ id: `si_${++itemSeq}`, price: { id: P.premiumEur }, quantity: 1, current_period_end: PERIOD_END }] } });
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await checkout(o, { plan: 'premium' })).status, 409);
  subs.get(o.sub)!.status = 'active';
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await checkout(o, { plan: 'premium' })).status, 409);
  assert.equal((await checkout(o, { plan: 'enterprise', seats: 4 })).status, 409);
  // a scheduled deletion refuses a new session (organization without a subscription)
  const d = await hostedOrg('delcheckout');
  assert.equal((await d.c.req('POST', `/api/v1/organizations/${d.id}/deletion`, { graceDays: 1 })).status, 200);
  assert.equal((await checkout(d, { plan: 'premium' })).status, 409);
});

test('a second paid subscription of the same customer is ended at Stripe and never mirrored; a stale mirrored one gives way', async () => {
  const o = await hostedOrg('dup');
  await subscribe(o, [[P.premiumEur, 1]]);
  const dup = `${o.sub}_dup`;
  subs.set(dup, { id: dup, customer: o.cus, status: 'active', currency: 'eur', cancel_at_period_end: false, items: { data: [{ id: `si_${++itemSeq}`, price: { id: P.enterpriseEur }, quantity: 9, current_period_end: PERIOD_END }] } });
  assert.equal((await webhook(evt(dup))).status, 200);
  assert.equal(subs.get(dup)!.status, 'canceled');
  assert.equal(subs.get(o.sub)!.status, 'active');
  const b = await row(o);
  assert.deepEqual([b.billing_plan, b.billing_seats], ['premium', 0]);
  assert.equal((await h.owner.query('SELECT stripe_subscription_id FROM organizations WHERE id = $1', [o.id])).rows[0].stripe_subscription_id, o.sub);
  // replaying the mirrored subscription's own event changes nothing and cancels nothing
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal(subs.get(o.sub)!.status, 'active');
  // the mirrored subscription is already ended at Stripe (its event is late): the new one is the real one
  subs.get(o.sub)!.status = 'canceled';
  const next = `${o.sub}_next`;
  subs.set(next, { id: next, customer: o.cus, status: 'active', currency: 'eur', cancel_at_period_end: false, items: { data: [{ id: `si_${++itemSeq}`, price: { id: P.premiumEur }, quantity: 1, current_period_end: PERIOD_END }] } });
  assert.equal((await webhook(evt(next))).status, 200);
  assert.equal(subs.get(next)!.status, 'active');
  assert.equal((await h.owner.query('SELECT stripe_subscription_id FROM organizations WHERE id = $1', [o.id])).rows[0].stripe_subscription_id, next);
});

test('portal changes are held to the same rules as checkout: seats within 3 and the members, one plan line, Premium quantity 1; corrections do not prorate', async () => {
  const o = await hostedOrg('portal');
  await subscribe(o, [[P.enterpriseEur, 5]]);
  const item = () => subs.get(o.sub)!.items.data[0];
  // seats lowered below the minimum
  item().quantity = 1;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal(item().quantity, 3);
  assert.equal(updatesOf(o.sub).at(-1)!.body.get('proration_behavior'), 'none');
  assert.equal((await row(o)).billing_seats, 3);
  // seats lowered below the members (owner + 4 = 5 members)
  await addMembers(o, 4);
  item().quantity = 4;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal(item().quantity, 5);
  assert.equal((await row(o)).billing_seats, 5);
  // seats above the cap
  item().quantity = 50_000;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal(item().quantity, 10_000);
  assert.equal((await row(o)).billing_seats, 10_000);
  // inside the rules: nothing is sent back to Stripe
  item().quantity = 8;
  const n = updatesOf(o.sub).length;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal(updatesOf(o.sub).length, n);
  assert.equal((await row(o)).billing_seats, 8);
  // a second plan line added in the portal: the highest plan stays, the other goes
  subs.get(o.sub)!.items.data.push({ id: `si_${++itemSeq}`, price: { id: P.premiumEur }, quantity: 2, current_period_end: PERIOD_END });
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.deepEqual(subs.get(o.sub)!.items.data.map((i) => [i.price.id, i.quantity]), [[P.enterpriseEur, 8]]);
  // Premium with a quantity of 3 is a quantity of 1
  const p = await hostedOrg('portalprem');
  await subscribe(p, [[P.premiumEur, 3]]);
  assert.equal(subs.get(p.sub)!.items.data[0].quantity, 1);
  assert.deepEqual([(await row(p)).billing_plan, (await row(p)).billing_seats], ['premium', 0]);
  // Stripe refusing the correction: the webhook fails (Stripe retries), the mirror does not move
  forcedStatus.set(`POST /v1/subscriptions/${p.sub}`, 500);
  try {
    subs.get(p.sub)!.items.data[0].quantity = 2;
    assert.notEqual((await webhook(evt(p.sub))).status, 200);
  } finally { forcedStatus.delete(`POST /v1/subscriptions/${p.sub}`); }
  assert.equal((await webhook(evt(p.sub))).status, 200);
  assert.equal(subs.get(p.sub)!.items.data[0].quantity, 1);
});

test('organization deletion ends every live subscription of the customer and expires open sessions, not only the mirrored one', async () => {
  const o = await hostedOrg('delall');
  await subscribe(o, [[P.premiumEur, 1]]);
  const other = `${o.sub}_other`, gone = `${o.sub}_gone`;
  const mk = (id: string, status: string) => subs.set(id, { id, customer: o.cus, status, currency: 'eur', cancel_at_period_end: false, items: { data: [{ id: `si_${++itemSeq}`, price: { id: P.premiumEur }, quantity: 1, current_period_end: PERIOD_END }] } });
  mk(other, 'active'); mk(gone, 'canceled');
  sessions.push({ id: `cs_open_${run}_delall`, customer: o.cus, status: 'open' });
  const { PurgeService } = await import('../retention/purge.service.js');
  const n = calls.length;
  await h.app.get(PurgeService).deleteOrganization(o.id);
  assert.equal(subs.get(o.sub)!.status, 'canceled');
  assert.equal(subs.get(other)!.status, 'canceled');
  const deleted = calls.slice(n).filter((c) => c.method === 'DELETE').map((c) => c.path);
  assert.ok(deleted.includes(`/v1/subscriptions/${other}`) && !deleted.includes(`/v1/subscriptions/${gone}`), 'an already ended subscription is left alone');
  assert.equal(sessions.find((s) => s.id === `cs_open_${run}_delall`)!.status, 'expired');
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 0);
  // listing the subscriptions failing: the organization stays for the next run
  const k = await hostedOrg('delfail');
  await subscribe(k, [[P.premiumEur, 1]]);
  forcedStatus.set('GET /v1/subscriptions', 500);
  try { await assert.rejects(h.app.get(PurgeService).deleteOrganization(k.id)); } finally { forcedStatus.delete('GET /v1/subscriptions'); }
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [k.id])).rowCount, 1);
  await h.app.get(PurgeService).deleteOrganization(k.id);
  assert.equal(subs.get(k.sub)!.status, 'canceled');
});

// ---------------------------------------------------------------------------------------------------------------------
// Removed prices, repeated changes in one period, old subscriptions, card confirmations (3-D Secure).
// ---------------------------------------------------------------------------------------------------------------------

const lastUpdate = (sub: string) => updatesOf(sub).at(-1)!.body;
const lines = (sub: string) => subs.get(sub)!.items.data.map((i) => [i.price.id, i.quantity]);
const END = new Date(PERIOD_END * 1000).toISOString();

test('removed price: off the catalog and new orders, but subscribers keep their plan, their line and can still change, resume or move to a price on sale', async () => {
  await register('premium', P.premiumGbp);
  const catalog = async () => (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json;
  assert.ok((await catalog()).currencies.includes('gbp'));
  const o = await hostedOrg('rmprice');
  await subscribe(o, [[P.premiumGbp, 1]], { currency: 'gbp' });
  assert.equal((await bill(o)).billingPlan, 'premium');
  const removed = await operator.req('DELETE', `/api/v1/operator/billing/prices/${P.premiumGbp}`);
  assert.equal(removed.status, 204, removed.text);
  assert.equal((await operator.req('DELETE', `/api/v1/operator/billing/prices/${P.premiumGbp}`)).status, 404, 'already removed');
  const listed = (await operator.req('GET', '/api/v1/operator/billing')).json.products.find((p: { key: string }) => p.key === 'premium').prices.find((p: { stripePriceId: string }) => p.stripePriceId === P.premiumGbp);
  assert.ok(listed.removedAt && listed.active === false, 'still listed for the operator, marked removed');
  assert.ok(!(await catalog()).currencies.includes('gbp'), 'no longer offered');
  const fresh = await hostedOrg('rmprice2');
  assert.equal((await checkout(fresh, { plan: 'premium', currency: 'gbp' })).status, 400, 'nobody can subscribe at a removed price');
  // A forced refresh (another price registered) reads Stripe again: the removed price stays off sale.
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'premium', stripePriceId: P.extraEur })).status, 201);
  assert.equal((await h.owner.query('SELECT active FROM billing_prices WHERE stripe_price_id = $1', [P.premiumGbp])).rows[0].active, false);
  // The subscriber: every later event still recognizes the line.
  assert.equal((await webhook(evt(o.sub))).status, 200);
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.modules], ['premium', PREMIUM_MODULES], 'the plan stays');
  // Cancelled from the portal, then resumed from the Plan page: no price on sale in gbp, the line keeps its own price.
  subs.get(o.sub)!.cancel_at_period_end = true;
  await webhook(evt(o.sub));
  const resumed = await patch(o, { plan: 'premium' });
  assert.equal(resumed.status, 200, resumed.text);
  assert.equal(subs.get(o.sub)!.cancel_at_period_end, false);
  assert.deepEqual(lines(o.sub), [[P.premiumGbp, 1]], 'never a second plan line');
  // Enterprise has no gbp price at all: refused, nothing sent.
  const n = updatesOf(o.sub).length;
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 400);
  assert.equal(updatesOf(o.sub).length, n);
  // An Enterprise subscriber at a removed price, while another eur Enterprise price is on sale: same plan keeps the old price
  // (same seats, more seats, fewer seats, resume); only another plan moves the line to the price on sale.
  const old = `price_ent_old_${run}`;
  const e = await hostedOrg('rmprice3');
  await register('enterprise', old);
  fakePrices.set(old, { id: old, active: true, currency: 'eur', type: 'recurring', unit_amount: 999, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } });
  await subscribe(e, [[old, 4]]);
  assert.equal((await operator.req('DELETE', `/api/v1/operator/billing/prices/${old}`)).status, 204);
  await webhook(evt(e.sub));
  assert.deepEqual([(await bill(e)).billingPlan, (await bill(e)).seats], ['enterprise', 4]);
  const m = updatesOf(e.sub).length;
  assert.equal((await patch(e, { plan: 'enterprise', seats: 4 })).status, 200);
  assert.equal(updatesOf(e.sub).length, m, 'same plan and seats: nothing to send');
  assert.deepEqual(lines(e.sub), [[old, 4]]);
  let r = await patch(e, { plan: 'enterprise', seats: 6 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([lastUpdate(e.sub).get('items[0][price]'), lastUpdate(e.sub).get('proration_behavior')], [old, 'always_invoice'], 'more seats: invoiced at the old price');
  assert.deepEqual(lines(e.sub), [[old, 6]]);
  assert.equal((await patch(e, { plan: 'enterprise', seats: 5 })).status, 200);
  assert.deepEqual([lastUpdate(e.sub).get('items[0][price]'), lastUpdate(e.sub).get('proration_behavior')], [old, 'none']);
  assert.deepEqual(lines(e.sub), [[old, 5]]);
  // Cancelled, then resumed with the scheduled seats (what the Plan page sends): the old price and the scheduled decrease stay.
  subs.get(e.sub)!.cancel_at_period_end = true;
  await webhook(evt(e.sub));
  r = await patch(e, { plan: 'enterprise', seats: 5 });
  assert.equal(r.status, 200, r.text);
  assert.equal(subs.get(e.sub)!.cancel_at_period_end, false);
  assert.equal(lastUpdate(e.sub).get('items[0][price]'), null, 'only the cancellation is undone');
  assert.deepEqual(lines(e.sub), [[old, 5]]);
  b = await bill(e);
  assert.deepEqual([b.seats, b.pendingChange?.seats, b.cancelAtPeriodEnd], [6, 5, false]);
  // Another plan: the line moves in place to the price on sale (the newest eur Premium price, registered above).
  assert.equal((await patch(e, { plan: 'premium' })).status, 200);
  assert.deepEqual(lines(e.sub), [[P.extraEur, 1]]);
  // A price Stripe never answered for counts as unread until it is removed: a removed price is not read again.
  const unreadId = `price_never_read_${run}`;
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'premium', stripePriceId: unreadId })).status, 201);
  const unread = async () => (await operator.req('GET', '/api/v1/operator/billing/status')).json.prices.unread as number;
  const before = await unread();
  assert.ok(before >= 1);
  assert.equal((await operator.req('DELETE', `/api/v1/operator/billing/prices/${unreadId}`)).status, 204);
  assert.equal(await unread(), before - 1);
  await h.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = $1', [unreadId]);
  // Registering the removed price again puts it back on sale (same product only).
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'enterprise', stripePriceId: P.premiumGbp })).status, 409, 'a price never changes product');
  const back = await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'premium', stripePriceId: P.premiumGbp });
  assert.equal(back.status, 201, back.text);
  assert.deepEqual([back.json.removedAt, back.json.active, back.json.currency], [null, true, 'gbp']);
  assert.ok((await catalog()).currencies.includes('gbp'));
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'premium', stripePriceId: P.premiumGbp })).status, 409, 'already on sale');
  const journal = (await h.owner.query(`SELECT action FROM operator_audit_log WHERE target = $1 ORDER BY ts`, [P.premiumGbp])).rows.map((r: { action: string }) => r.action);
  assert.deepEqual(journal.slice(-2), ['operator.billing.price.remove', 'operator.billing.price.restore']);
  await h.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = ANY($1)', [[P.premiumGbp, P.extraEur, `price_ent_old_${run}`]]);
});

test('repeated changes in one period: going back up to what was paid is free, only the part above it is invoiced, and kept rights never outlive their period', async () => {
  // Enterprise 5 → Premium (kept: Enterprise 5) → Enterprise 3 → Enterprise 5: all within what was paid.
  const o = await hostedOrg('updown');
  await subscribe(o, [[P.enterpriseEur, 5]]);
  assert.equal((await patch(o, { plan: 'premium' })).status, 200);
  let r = await patch(o, { plan: 'enterprise', seats: 3 });
  assert.equal(r.status, 200, r.text);
  assert.equal(lastUpdate(o.sub).get('proration_behavior'), 'none', 'already paid for this period');
  assert.equal(lastUpdate(o.sub).get('payment_behavior'), null);
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', 5, { plan: 'enterprise', seats: 3, effectiveAt: END }]);
  assert.equal((await row(o)).retained_until.toISOString(), END, 'the same deadline');
  assert.equal((await patch(o, { plan: 'enterprise', seats: 5 })).status, 200);
  assert.equal(lastUpdate(o.sub).get('proration_behavior'), 'none');
  b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', 5, null], 'the decrease is called off');
  assert.deepEqual(lines(o.sub), [[P.enterpriseEur, 5]]);
  // Seats 8 → 4 → 6: within the 8 paid.
  const s = await hostedOrg('seatsupdown');
  await subscribe(s, [[P.enterpriseEur, 8]]);
  assert.equal((await patch(s, { plan: 'enterprise', seats: 4 })).status, 200);
  assert.equal((await patch(s, { plan: 'enterprise', seats: 6 })).status, 200);
  assert.equal(lastUpdate(s.sub).get('proration_behavior'), 'none');
  assert.deepEqual([(await bill(s)).seats, (await bill(s)).pendingChange?.seats], [8, 6]);
  // Above what was paid (8 kept, 4 scheduled → 10): the line first goes back to the 8 paid seats without charge, then 8 → 10 is invoiced.
  assert.equal((await patch(s, { plan: 'enterprise', seats: 4 })).status, 200);
  const n = updatesOf(s.sub).length;
  r = await patch(s, { plan: 'enterprise', seats: 10 });
  assert.equal(r.status, 200, r.text);
  const [restore, charge] = updatesOf(s.sub).slice(n);
  assert.deepEqual([restore.body.get('items[0][quantity]'), restore.body.get('proration_behavior'), restore.body.get('payment_behavior')], ['8', 'none', null]);
  assert.deepEqual([charge.body.get('items[0][quantity]'), charge.body.get('proration_behavior'), charge.body.get('payment_behavior')], ['10', 'always_invoice', 'error_if_incomplete']);
  b = await bill(s);
  assert.deepEqual([b.seats, b.pendingChange], [10, null]);
  // Same from Premium (Enterprise 5 kept) to Enterprise 7.
  const p = await hostedOrg('upabove');
  await subscribe(p, [[P.enterpriseEur, 5]]);
  await patch(p, { plan: 'premium' });
  const m = updatesOf(p.sub).length;
  assert.equal((await patch(p, { plan: 'enterprise', seats: 7 })).status, 200);
  assert.deepEqual(updatesOf(p.sub).slice(m).map((c) => [c.body.get('items[0][price]'), c.body.get('items[0][quantity]'), c.body.get('proration_behavior')]), [[P.enterpriseEur, '5', 'none'], [P.enterpriseEur, '7', 'always_invoice']]);
  assert.deepEqual([(await bill(p)).billingPlan, (await bill(p)).seats], ['enterprise', 7]);
});

test('resume after a scheduled decrease: sending the scheduled plan only undoes the cancellation, the decrease and the kept rights stay', async () => {
  const o = await hostedOrg('resumedown');
  await subscribe(o, [[P.enterpriseEur, 8]]);
  assert.equal((await patch(o, { plan: 'premium' })).status, 200);
  subs.get(o.sub)!.cancel_at_period_end = true;
  await webhook(evt(o.sub));
  const n = updatesOf(o.sub).length;
  const r = await patch(o, { plan: 'premium' });
  assert.equal(r.status, 200, r.text);
  const sent = updatesOf(o.sub).slice(n);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].body.get('cancel_at_period_end'), sent[0].body.get('items[0][price]'), sent[0].body.get('proration_behavior')], ['false', null, 'none']);
  assert.deepEqual(lines(o.sub), [[P.premiumEur, 1]]);
  const b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange?.plan, b.cancelAtPeriodEnd], ['enterprise', 8, 'premium', false]);
  assert.equal((await row(o)).retained_until.toISOString(), END);
});

test('repeated changes in one period: when the payment above the paid level fails, the scheduled decrease is put back and nothing is granted', async () => {
  const o = await hostedOrg('upfail');
  await subscribe(o, [[P.enterpriseEur, 5]]);
  await patch(o, { plan: 'premium' });
  const before = await row(o);
  needsAction.add(o.sub);
  try {
    const r = await patch(o, { plan: 'enterprise', seats: 9 });
    assert.equal(r.status, 402, r.text);
    assert.match(r.json.message, /5 seats/, 'says how to get the paid seats back without paying');
  } finally { needsAction.delete(o.sub); }
  assert.deepEqual(lines(o.sub), [[P.premiumEur, 1]], 'the line is back to the scheduled Premium');
  assert.equal(lastUpdate(o.sub).get('proration_behavior'), 'none');
  assert.deepEqual(await row(o), before, 'the mirror did not move');
  let b = await bill(o);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange?.plan], ['enterprise', 5, 'premium']);
  // Any other Stripe failure: same rollback, 502.
  forcedStatus.set(`POST /v1/subscriptions/${o.sub}`, 500);
  let calls0 = 0;
  const realGet = forcedStatus.get.bind(forcedStatus);
  // Let the restore through and fail only the charge: the forced status is lifted after the first POST.
  forcedStatus.get = (k: string) => { if (k === `POST /v1/subscriptions/${o.sub}` && ++calls0 === 1) return undefined; return realGet(k); };
  try {
    assert.equal((await patch(o, { plan: 'enterprise', seats: 9 })).status, 502);
  } finally { forcedStatus.get = realGet; forcedStatus.delete(`POST /v1/subscriptions/${o.sub}`); }
  // The rollback hit the forced 500 too: the line stays on the kept Enterprise 5, never above what was paid, and the next sync says so.
  await webhook(evt(o.sub));
  b = await bill(o);
  assert.ok(b.billingPlan === 'enterprise' && b.seats === 5, JSON.stringify(b));
});

test('kept rights are never stretched: a later event with a later period end (a renewal read early, a moved billing anchor) keeps the original deadline', async () => {
  const o = await hostedOrg('stretch');
  await subscribe(o, [[P.enterpriseEur, 6]]);
  await patch(o, { plan: 'premium' });
  assert.equal((await row(o)).retained_until.toISOString(), END);
  for (const it of subs.get(o.sub)!.items.data) it.current_period_end = PERIOD_END + 30 * 86_400;
  try {
    assert.equal((await webhook(evt(o.sub))).status, 200);
    const r = await row(o);
    assert.equal(r.retained_until.toISOString(), END, 'not one period more for free');
    assert.deepEqual([r.retained_plan, r.retained_seats, r.billing_plan], ['enterprise', 6, 'premium']);
    // once the deadline is over, the next event drops the kept rights for good
    await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
    assert.equal((await webhook(evt(o.sub))).status, 200);
    const after = await row(o);
    assert.deepEqual([after.retained_plan, after.retained_until, after.billing_plan], [null, null, 'premium']);
    assert.equal((await bill(o)).billingPlan, 'premium');
  } finally { for (const it of subs.get(o.sub)!.items.data) it.current_period_end = PERIOD_END; }
});

test('old subscriptions: moving to the plan already held is free; only a higher plan is invoiced, and the old lines go once it is paid', async () => {
  for (const [k, p] of [['project', P.projectEur], ['sso', P.ssoEur], ['ai_replay', P.aiEur]] as const) await register(k, p);
  // Old Enterprise (sso line, no seat cap) → Enterprise 4: within what was paid.
  const e = await hostedOrg('legent');
  await subscribe(e, [[P.projectEur, 2], [P.ssoEur, 1]]);
  assert.equal((await patch(e, { plan: 'enterprise', seats: 4 })).status, 200);
  assert.equal(lastUpdate(e.sub).get('proration_behavior'), 'none');
  assert.deepEqual(lines(e.sub), [[P.enterpriseEur, 4]]);
  let b = await bill(e);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', null, { plan: 'enterprise', seats: 4, effectiveAt: END }], 'no seat cap until the period end');
  // Old Premium (project lines) → Premium: free; → Enterprise: invoiced, old lines emptied in the paid change, then removed.
  const p = await hostedOrg('legprem');
  await subscribe(p, [[P.projectEur, 3], [P.aiEur, 1]]);
  assert.equal((await patch(p, { plan: 'premium' })).status, 200);
  assert.equal(lastUpdate(p.sub).get('proration_behavior'), 'none');
  assert.deepEqual(lines(p.sub), [[P.premiumEur, 1]]);
  const q = await hostedOrg('legup');
  await subscribe(q, [[P.projectEur, 3], [P.aiEur, 1]]);
  const n = updatesOf(q.sub).length;
  assert.equal((await patch(q, { plan: 'enterprise', seats: 3 })).status, 200);
  const [charge, cleanup] = updatesOf(q.sub).slice(n);
  assert.equal(charge.body.get('proration_behavior'), 'always_invoice');
  assert.equal(charge.body.get('payment_behavior'), 'pending_if_incomplete');
  assert.ok(![...charge.body.keys()].some((k) => k.endsWith('[deleted]')), 'a pending update cannot delete lines: they are set to 0');
  assert.deepEqual(formItems(charge.body).filter((i) => i.id).map((i) => i.quantity), ['0', '0']);
  assert.equal(cleanup.body.get('proration_behavior'), 'none');
  assert.deepEqual(lines(q.sub), [[P.enterpriseEur, 3]], 'the emptied old lines are removed once the change is applied');
  b = await bill(q);
  assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', 3, null]);
});

test('3-D Secure: an upgrade that needs a card confirmation grants nothing until Stripe applies it, sends the owner to the invoice page, and never grants after expiry', async () => {
  const o = await hostedOrg('sca');
  await subscribe(o, [[P.enterpriseEur, 3]]);
  await addMembers(o, 2); // 3 of 3 seats
  needsAction.add(o.sub);
  const r = await patch(o, { plan: 'enterprise', seats: 5 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.url, INVOICE_URL, 'the owner confirms the payment on the invoice page');
  assert.ok(subs.get(o.sub)!.pending_update);
  assert.equal(updatesOf(o.sub).at(-1)!.body.has('cancel_at_period_end'), false, 'no cancellation to undo: not sent');
  const waiting = async () => {
    const b = await bill(o);
    assert.deepEqual([b.billingPlan, b.seats, b.pendingChange], ['enterprise', 3, null], 'nothing granted before the payment');
    const inv = await invite(o, `sca-${randomUUID()}@e2e.test`);
    assert.equal(inv.status, 402, 'no extra seat yet');
  };
  await waiting();
  assert.equal((await webhook(evt(o.sub))).status, 200, 'an event while the change is pending');
  await waiting();
  assert.ok(subs.get(o.sub)!.pending_update, 'the webhook sent nothing that would drop the pending change');
  const actions = (await h.owner.query('SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE $2', [o.id, 'billing.subscription.%'])).rows.map((x: { action: string }) => x.action);
  assert.ok(actions.includes('billing.subscription.payment_pending') && !actions.includes('billing.subscription.update'), actions.join());
  // Paid: Stripe applies the change and says so; the seats are granted.
  payPending(o.sub);
  assert.equal((await webhook(evt(o.sub, 'customer.subscription.pending_update_applied'))).status, 200);
  assert.equal((await bill(o)).seats, 5);
  assert.equal((await invite(o, `sca-ok-${run}@e2e.test`)).status, 201);
  // Premium → Enterprise left unpaid: Stripe drops it, sso never opens.
  const p = await hostedOrg('sca2');
  const sso = () => ssoProbe(p, { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' });
  await subscribe(p, [[P.premiumEur, 1]]);
  needsAction.add(p.sub);
  assert.equal((await patch(p, { plan: 'enterprise', seats: 3 })).json.url, INVOICE_URL);
  assert.equal((await sso()).status, 402);
  expirePending(p.sub);
  assert.equal((await webhook(evt(p.sub, 'customer.subscription.pending_update_expired'))).status, 200);
  assert.deepEqual([(await bill(p)).billingPlan, (await sso()).status], ['premium', 402]);
  assert.deepEqual(lines(p.sub), [[P.premiumEur, 1]]);
  // Set to end at the period end, then an upgrade that waits for its payment: the resume rides with the change, so an unpaid
  // upgrade leaves the cancellation in place, and a paid one resumes the subscription.
  const c = await hostedOrg('sca4');
  await subscribe(c, [[P.premiumEur, 1]]);
  subs.get(c.sub)!.cancel_at_period_end = true;
  assert.equal((await webhook(evt(c.sub))).status, 200);
  needsAction.add(c.sub);
  assert.equal((await patch(c, { plan: 'enterprise', seats: 3 })).json.url, INVOICE_URL);
  assert.equal(updatesOf(c.sub).at(-1)!.body.get('cancel_at_period_end'), 'false');
  assert.deepEqual([(await bill(c)).billingPlan, (await bill(c)).cancelAtPeriodEnd], ['premium', true], 'nothing changes before the payment');
  expirePending(c.sub);
  assert.equal((await webhook(evt(c.sub, 'customer.subscription.pending_update_expired'))).status, 200);
  assert.deepEqual([(await bill(c)).billingPlan, (await bill(c)).cancelAtPeriodEnd], ['premium', true], 'unpaid: still ends at the period end');
  needsAction.add(c.sub);
  assert.equal((await patch(c, { plan: 'enterprise', seats: 3 })).json.url, INVOICE_URL);
  payPending(c.sub);
  assert.equal((await webhook(evt(c.sub, 'customer.subscription.pending_update_applied'))).status, 200);
  assert.deepEqual([(await bill(c)).billingPlan, (await bill(c)).cancelAtPeriodEnd], ['enterprise', false], 'paid: Enterprise, and it renews');
  // A decrease never asks for a payment.
  const d = await hostedOrg('sca3');
  await subscribe(d, [[P.enterpriseEur, 4]]);
  needsAction.add(d.sub);
  try {
    const down = await patch(d, { plan: 'premium' });
    assert.equal(down.status, 200, down.text);
    assert.notEqual(down.json.url, INVOICE_URL);
  } finally { needsAction.delete(d.sub); }
});

// ---------------------------------------------------------------------------------------------------------------------
// Starter: a fixed-price plan between Free and Premium (5 projects, no paid module).
// ---------------------------------------------------------------------------------------------------------------------

const STARTER_LIMITS = { events_per_month: 250_000, replay_sessions_per_month: 500, replay_bytes_per_month: 5_368_709_120 };
const publicPlans = async () => (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.plans as { key: string; prices: Record<string, unknown>; limits: unknown; modules: string[]; projects: number | null }[];
type Tier = 'free' | 'starter' | 'premium' | 'enterprise';
const TIERS: Tier[] = ['free', 'starter', 'premium', 'enterprise'];
const LINE: Record<Exclude<Tier, 'free'>, [string, number]> = { starter: [P.starterEur, 1], premium: [P.premiumEur, 1], enterprise: [P.enterpriseEur, 3] };
const LIMITS_OF: Record<Tier, object> = { free: FREE_LIMITS, starter: STARTER_LIMITS, premium: PREMIUM_LIMITS, enterprise: ENTERPRISE_LIMITS };
const PROJECTS_OF: Record<Tier, number | null> = { free: 1, starter: 5, premium: null, enterprise: null };
/** What the organization is entitled to right now, read through the API. */
async function assertPlan(o: Org, tier: Tier, next: Tier | null, why: string) {
  const b = await bill(o);
  assert.deepEqual([b.billingPlan, b.pendingChange?.plan ?? null, b.projectLimit, b.limits, b.modules],
    [tier, next, PROJECTS_OF[tier], LIMITS_OF[tier], [...PLAN_MODULES[tier]]], why);
}
/** Every kind of subscription event, late, twice and in any order: the state is read from Stripe again, so nothing may move. */
async function replay(o: Org) {
  const before = await row(o);
  for (const type of ['customer.subscription.updated', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.pending_update_expired']) {
    assert.equal((await webhook(evt(o.sub, type))).status, 200);
  }
  assert.deepEqual(await row(o), before, 'replayed and late events change nothing');
}

test('Starter without a price: hidden from the public catalog and refused by checkout and plan changes; it appears once the operator links a price', async () => {
  const o = await hostedOrg('st0');
  assert.ok(!(await publicPlans()).some((p) => p.key === 'starter'));
  assert.deepEqual((await bill(o)).unlistedPlans, []);
  const n = calls.filter((c) => c.path === '/v1/checkout/sessions').length;
  const refused = await checkout(o, { plan: 'starter' });
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.json.message, /no price in eur/);
  assert.equal(calls.filter((c) => c.path === '/v1/checkout/sessions').length, n, 'Stripe was not called');
  await subscribe(o, [[P.premiumEur, 1]]);
  assert.equal((await patch(o, { plan: 'starter' })).status, 400);
  assert.equal((await row(o)).billing_plan, 'premium');
  const added = await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'starter', stripePriceId: P.starterEur });
  assert.equal(added.status, 201, added.text);
  assert.deepEqual([added.json.currency, added.json.unitAmount], ['eur', 899], 'read from Stripe');
  const plans = await publicPlans();
  assert.deepEqual(plans.map((p) => p.key), TIERS, 'cheapest first');
  assert.deepEqual({ ...plans[1], name: undefined, upcoming: undefined }, { key: 'starter', name: undefined, upcoming: undefined, prices: { eur: { unitAmount: 899, interval: 'month' } }, limits: STARTER_LIMITS, modules: [], projects: 5 });
  // The operator tunes its quotas like those of the other plans.
  const tuned = await operator.req('PATCH', '/api/v1/operator/billing/settings', { starterLimits: { events_per_month: 42 } });
  assert.equal(tuned.status, 200, tuned.text);
  assert.deepEqual((await publicPlans())[1].limits, { events_per_month: 42 });
  await operator.req('PATCH', '/api/v1/operator/billing/settings', { starterLimits: STARTER_LIMITS });
});

test('Starter: one line of quantity 1 (seats ignored), no module, no credits, no seat cap; five projects, never a sixth, even asked at the same time', async () => {
  const o = await hostedOrg('st1');
  const r = await checkout(o, { plan: 'starter', seats: 9 });
  assert.equal(r.status, 201, r.text);
  const session = calls.filter((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions').at(-1)!.body;
  assert.deepEqual([session.get('line_items[0][price]'), session.get('line_items[0][quantity]')], [P.starterEur, '1']);
  await assertPlan(o, 'free', null, 'an unpaid checkout grants nothing');
  await subscribe(o, [[P.starterEur, 1]]);
  await assertPlan(o, 'starter', null, 'paid');
  assert.equal((await bill(o)).seats, null);
  assert.equal((await invite(o, `st1-${run}@e2e.test`)).status, 201, 'members are not limited');
  assert.deepEqual((await ssoProbe(o, {})).status, 402, 'no paid module');
  const credits = await o.c.req('PUT', `${o.url}/credits`, { enabled: true });
  assert.deepEqual([credits.status, credits.json.error], [402, 'paid_plan_required']);
  for (let i = 0; i < 4; i++) assert.equal((await makeProject(o, `p${i}`)).status, 201);
  const race = (await Promise.all([1, 2, 3].map((i) => makeProject(o, `race${i}`)))).map((x) => x.status).sort((a, b) => a - b);
  assert.deepEqual(race, [201, 429, 429], 'the fifth place is given once');
  const sixth = await makeProject(o, 'sixth');
  assert.match(sixth.json.message, /Project limit reached \(5\)/);
  assert.equal((await bill(o)).usage.projects, 5);
  // A quantity changed in the Stripe portal is put back to 1.
  subs.get(o.sub)!.items.data[0].quantity = 4;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.deepEqual(lines(o.sub), [[P.starterEur, 1]]);
  assert.equal(lastUpdate(o.sub).get('proration_behavior'), 'none');
});

for (const from of TIERS) for (const to of TIERS) {
  if (from === to) continue;
  test(`plans: ${from} to ${to}, with events received twice and out of order`, async () => {
    const o = await hostedOrg(`t${from.slice(0, 2)}${to.slice(0, 2)}`);
    const up = TIERS.indexOf(to) > TIERS.indexOf(from);
    if (from !== 'free') { await subscribe(o, [LINE[from]]); await assertPlan(o, from, null, 'start'); }
    if (from === 'free') {
      assert.equal((await checkout(o, { plan: to })).status, 201);
      await assertPlan(o, 'free', null, 'nothing before the payment');
      // The first payment waits for a card confirmation, then goes through.
      await subscribe(o, [LINE[to as 'starter']], { status: 'incomplete' });
      await assertPlan(o, 'free', null, 'incomplete: nothing granted');
      subs.get(o.sub)!.status = 'active';
      assert.equal((await webhook(evt(o.sub))).status, 200);
      await assertPlan(o, to, null, 'paid');
      return replay(o);
    }
    if (to === 'free') {
      subs.get(o.sub)!.cancel_at_period_end = true; // from the Stripe portal
      assert.equal((await webhook(evt(o.sub))).status, 200);
      await assertPlan(o, from, null, 'kept until the end of the period');
      await replay(o);
      subs.get(o.sub)!.status = 'canceled';
      assert.equal((await webhook(evt(o.sub, 'customer.subscription.deleted'))).status, 200);
      await assertPlan(o, 'free', null, 'over');
      await replay(o); // an `updated` sent before the end and received after it must not bring the plan back
      return assertPlan(o, 'free', null, 'still over');
    }
    if (up) {
      // Refused or unconfirmed card: nothing changes, then nobody pays.
      needsAction.add(o.sub);
      const wait = await patch(o, { plan: to });
      assert.deepEqual([wait.status, wait.json.url], [200, INVOICE_URL], wait.text);
      await assertPlan(o, from, null, '3-D Secure pending');
      await replay(o);
      assert.ok(subs.get(o.sub)!.pending_update, 'the events did not drop the change being paid');
      expirePending(o.sub);
      assert.equal((await webhook(evt(o.sub, 'customer.subscription.pending_update_expired'))).status, 200);
      await assertPlan(o, from, null, 'never paid');
      // Same again, confirmed this time.
      needsAction.add(o.sub);
      await patch(o, { plan: to });
      payPending(o.sub);
      assert.equal((await webhook(evt(o.sub, 'customer.subscription.pending_update_applied'))).status, 200);
      await assertPlan(o, to, null, 'paid');
      assert.deepEqual(lines(o.sub), [LINE[to]], 'one line, changed in place');
      return replay(o);
    }
    // Decrease: no charge, no credit, everything kept until the end of the period.
    const down = await patch(o, { plan: to });
    assert.equal(down.status, 200, down.text);
    assert.deepEqual([lastUpdate(o.sub).get('proration_behavior'), lastUpdate(o.sub).get('payment_behavior')], ['none', null]);
    await assertPlan(o, from, to, 'kept, change announced');
    await replay(o);
    // Choosing the paid plan again calls the decrease off, without payment.
    needsAction.add(o.sub); // a payment, if one was asked, would fail
    try { assert.equal((await patch(o, { plan: from })).status, 200); } finally { needsAction.delete(o.sub); }
    assert.equal(lastUpdate(o.sub).get('proration_behavior'), 'none');
    assert.deepEqual(lines(o.sub), [LINE[from]]);
    await assertPlan(o, from, null, 'decrease called off');
    assert.equal((await patch(o, { plan: to })).status, 200);
    await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
    await assertPlan(o, to, null, 'the next period');
    assert.equal((await webhook(evt(o.sub))).status, 200);
    await assertPlan(o, to, null, 'and after the renewal event');
  });
}

test('Premium kept with Starter scheduled, then Enterprise: what was paid for Premium is credited; a failed payment leaves the schedule as it was', async () => {
  const o = await hostedOrg('stkept');
  await subscribe(o, [[P.premiumEur, 1]]);
  assert.equal((await patch(o, { plan: 'starter' })).status, 200);
  const before = await row(o);
  needsAction.add(o.sub);
  try {
    const r = await patch(o, { plan: 'enterprise', seats: 3 });
    assert.deepEqual([r.status, r.json.error, r.json.plan], [402, 'payment_failed_kept', 'premium'], r.text);
  } finally { needsAction.delete(o.sub); }
  assert.deepEqual(lines(o.sub), [[P.starterEur, 1]], 'back to the scheduled Starter');
  assert.deepEqual(await row(o), before);
  const n = updatesOf(o.sub).length;
  assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200);
  assert.deepEqual(updatesOf(o.sub).slice(n).map((c) => [c.body.get('items[0][price]'), c.body.get('items[0][quantity]'), c.body.get('proration_behavior'), c.body.get('payment_behavior')]), [
    [P.premiumEur, '1', 'none', null], [P.enterpriseEur, '3', 'always_invoice', 'error_if_incomplete'],
  ]);
  await assertPlan(o, 'enterprise', null, 'paid');
  // Enterprise kept, Starter scheduled, then Premium: within what was paid, so only the next invoice changes.
  const e = await hostedOrg('stkept2');
  await subscribe(e, [[P.enterpriseEur, 4]]);
  await patch(e, { plan: 'starter' });
  assert.equal((await patch(e, { plan: 'premium' })).status, 200);
  assert.equal(lastUpdate(e.sub).get('proration_behavior'), 'none');
  await assertPlan(e, 'enterprise', 'premium', 'the schedule moves from Starter to Premium');
  assert.equal((await row(e)).retained_until.toISOString(), END);
});

test('a price raised since the subscription: an upgrade after a decrease credits the price that was paid, never the one on sale; nor by going back first', async () => {
  const old = `price_premium_old_${run}`;
  await register('premium', old); // paid by its subscribers; P.premiumEur is what is on sale now
  await h.owner.query('UPDATE billing_prices SET removed_at = now(), active = false WHERE stripe_price_id = $1', [old]);
  try {
    const sent = (o: Org, from: number) => updatesOf(o.sub).slice(from).map((c) => [c.body.get('items[0][price]'), c.body.get('proration_behavior')]);
    const o = await hostedOrg('raise');
    await subscribe(o, [[old, 1]]);
    assert.equal((await patch(o, { plan: 'starter' })).status, 200);
    await replay(o);
    let n = updatesOf(o.sub).length;
    assert.equal((await patch(o, { plan: 'enterprise', seats: 3 })).status, 200);
    assert.deepEqual(sent(o, n), [[old, 'none'], [P.enterpriseEur, 'always_invoice']], 'credited at the old price');
    const back = await hostedOrg('raiseback');
    await subscribe(back, [[old, 1]]);
    await patch(back, { plan: 'starter' });
    n = updatesOf(back.sub).length;
    assert.equal((await patch(back, { plan: 'premium' })).status, 200);
    assert.deepEqual(sent(back, n), [[old, 'none']], 'back to the price it had');
    // Rights that came from the lines of an older offer have no plan price: nothing is put back, Stripe credits the smaller plan.
    const legacy = await hostedOrg('raiselegacy');
    await subscribe(legacy, [[P.projectEur, 1]]);
    assert.equal((await patch(legacy, { plan: 'starter' })).status, 200);
    n = updatesOf(legacy.sub).length;
    assert.equal((await patch(legacy, { plan: 'enterprise', seats: 3 })).status, 200);
    assert.deepEqual(sent(legacy, n), [[P.enterpriseEur, 'always_invoice']]);
    // Enterprise kept, its price raised too, more seats than paid: the seats go back at the price that was paid.
    const oldSeat = `price_ent_old_${run}`;
    await register('enterprise', oldSeat);
    try {
      const e = await hostedOrg('raiseent');
      await subscribe(e, [[oldSeat, 4]]);
      await patch(e, { plan: 'premium' });
      n = updatesOf(e.sub).length;
      assert.equal((await patch(e, { plan: 'enterprise', seats: 6 })).status, 200);
      assert.deepEqual(sent(e, n)[0], [oldSeat, 'none']);
      assert.deepEqual(lines(e.sub), [[oldSeat, 6]], 'the plan never stopped: its price stays');
    } finally { await h.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = $1', [oldSeat]); }
  } finally { await h.owner.query('DELETE FROM billing_prices WHERE stripe_price_id = $1', [old]); }
});

test('two plan lines on one subscription: the highest wins, the other is removed', async () => {
  const o = await hostedOrg('sttwo');
  await subscribe(o, [[P.starterEur, 1], [P.premiumEur, 1]]);
  assert.deepEqual(lines(o.sub), [[P.premiumEur, 1]]);
  await assertPlan(o, 'premium', null, 'Premium');
});

test('more projects than the new plan allows: none is removed or stopped, only a new one is refused until there is room', async () => {
  const o = await hostedOrg('stmany');
  await subscribe(o, [[P.premiumEur, 1]]);
  const made: { id: string; publicKey: string }[] = [];
  for (let i = 0; i < 7; i++) made.push((await makeProject(o, `m${i}`, { allowedOrigins: ['https://shop.example.com'] })).json);
  assert.equal((await patch(o, { plan: 'starter' })).status, 200);
  assert.equal((await makeProject(o, 'still-premium')).status, 201, 'Premium until the end of the period');
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  const b = await bill(o);
  assert.deepEqual([b.billingPlan, b.projectLimit, b.usage.projects], ['starter', 5, 8]);
  assert.equal((await o.c.req('GET', '/api/v1/projects')).json.length, 8, 'all listed');
  const last = made[6];
  assert.equal((await o.c.req('PATCH', `/api/v1/projects/${last.id}`, { name: 'renamed' })).status, 200, 'still editable');
  const sent = await new Client(h.base, { origin: 'https://shop.example.com' }).req('POST', '/i/v1/events', { api_key: last.publicKey, sent_at: new Date().toISOString(), batch: [{ id: uuid7(), event: '$pageview', ts: new Date().toISOString(), distinct_id: 'd1' }] });
  assert.ok(sent.status < 300, `still collects: ${sent.status} ${sent.text}`);
  assert.equal((await makeProject(o, 'ninth')).status, 429);
  await h.owner.query('DELETE FROM projects WHERE organization_id = $1 AND id <> ALL($2)', [o.id, made.slice(0, 5).map((p) => p.id)]);
  assert.equal((await makeProject(o, 'at the limit')).status, 429, 'exactly 5: no room');
  await h.owner.query('DELETE FROM projects WHERE id = $1', [made[0].id]);
  assert.equal((await makeProject(o, 'room again')).status, 201);
});

test('Starter price taken off sale: hidden from the public, its subscribers keep it, still see it and can resume or come back to it', async () => {
  const o = await hostedOrg('stoff');
  await subscribe(o, [[P.starterEur, 1]]);
  assert.equal((await operator.req('DELETE', `/api/v1/operator/billing/prices/${P.starterEur}`)).status, 204);
  try {
    assert.ok(!(await publicPlans()).some((p) => p.key === 'starter'));
    assert.equal((await webhook(evt(o.sub))).status, 200);
    await assertPlan(o, 'starter', null, 'kept');
    const [own] = (await bill(o)).unlistedPlans;
    assert.deepEqual([own.key, own.prices, own.projects, own.limits], ['starter', {}, 5, STARTER_LIMITS]);
    subs.get(o.sub)!.cancel_at_period_end = true;
    await webhook(evt(o.sub));
    assert.equal((await patch(o, { plan: 'starter' })).status, 200, 'resumed at its own price');
    assert.equal((await bill(o)).cancelAtPeriodEnd, false);
    assert.deepEqual(lines(o.sub), [[P.starterEur, 1]]);
    const other = await hostedOrg('stoff2');
    assert.equal((await checkout(other, { plan: 'starter' })).status, 400, 'nobody new');
    assert.deepEqual((await bill(other)).unlistedPlans, []);
  } finally {
    assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'starter', stripePriceId: P.starterEur })).status, 201);
  }
});
