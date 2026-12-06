// FR-ORG-14: self-serve billing against a local fake of the Stripe API (checkout, signed webhook, plan sync, portal, downgrade).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, start, uuid7, type Harness } from './harness.js';

const run = randomUUID().slice(0, 8);
const WHSEC = 'whsec_e2e';
const OPERATOR_EMAIL = `billing-op-${run}@e2e.test`;
const FREE = `Free-${run}`, PRICE = `price_pro_${run}`, SUB = `sub_${run}`;
let CUS = '';
const PERIOD_END = 1_900_000_000;
// Catalog prices of the per-project offer (the amounts and currencies live at the fake Stripe: the server reads them from there).
const P = {
  projectEur: `price_proj_eur_${run}`, projectUsd: `price_proj_usd_${run}`, ssoEur: `price_sso_eur_${run}`, aiEur: `price_ai_eur_${run}`, aiUsd: `price_ai_usd_${run}`,
  yearly: `price_yearly_${run}`, tiered: `price_tiered_${run}`, archived: `price_archived_${run}`, unknown: `price_unknown_${run}`, extraEur: `price_extra_eur_${run}`,
};

const calls: { method: string; path: string; body: URLSearchParams }[] = [];
/** `METHOD /path` → HTTP status the fake Stripe answers with instead of its normal reply. */
const forcedStatus = new Map<string, number>();
/** Latency of subscription reads: widens the window in which concurrent webhooks and changes interleave. */
let getDelayMs = 0;
interface FakeItem { id: string; price: { id: string }; quantity: number; current_period_end: number }
interface FakeSub { id: string; customer: string; status: string; currency?: string; cancel_at_period_end: boolean; items: { data: FakeItem[] } }
const fakePrices = new Map<string, Record<string, unknown>>([
  [P.projectEur, { id: P.projectEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 500, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.projectUsd, { id: P.projectUsd, active: true, currency: 'usd', type: 'recurring', unit_amount: 600, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.ssoEur, { id: P.ssoEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 2900, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.aiEur, { id: P.aiEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 1900, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.aiUsd, { id: P.aiUsd, active: true, currency: 'usd', type: 'recurring', unit_amount: 2100, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.yearly, { id: P.yearly, active: true, currency: 'eur', type: 'recurring', unit_amount: 9900, billing_scheme: 'per_unit', recurring: { interval: 'year', interval_count: 1 } }],
  [P.tiered, { id: P.tiered, active: true, currency: 'eur', type: 'recurring', unit_amount: null, billing_scheme: 'tiered', tiers_mode: 'graduated', recurring: { interval: 'month', interval_count: 1 } }],
  [P.archived, { id: P.archived, active: false, currency: 'eur', type: 'recurring', unit_amount: 100, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
  [P.extraEur, { id: P.extraEur, active: true, currency: 'eur', type: 'recurring', unit_amount: 3300, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1 } }],
]);
const subs = new Map<string, FakeSub>();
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
    if (path === '/v1/checkout/sessions') return send({ url: 'https://checkout.stripe.test/s' });
    if (path === '/v1/billing_portal/sessions') return send({ url: 'https://billing.stripe.test/p' });
    const price = /^\/v1\/prices\/(.+)$/.exec(path);
    if (price) return fakePrices.has(price[1]) ? send(fakePrices.get(price[1])) : send({ error: { message: 'No such price' } }, 404);
    const sub = /^\/v1\/subscriptions\/(.+)$/.exec(path);
    const s = sub && subs.get(sub[1]);
    if (s) {
      if (req.method === 'GET' && getDelayMs) await new Promise((r) => setTimeout(r, getDelayMs));
      if (req.method === 'DELETE') s.status = 'canceled';
      if (req.method === 'POST') {
        for (const it of formItems(body)) {
          const current = it.id && s.items.data.find((i) => i.id === it.id);
          if (it.deleted === 'true') s.items.data = s.items.data.filter((i) => i.id !== it.id);
          else if (current) { if (it.price) current.price.id = it.price; if (it.quantity) current.quantity = Number(it.quantity); }
          else s.items.data.push({ id: `si_${++itemSeq}`, price: { id: it.price }, quantity: Number(it.quantity ?? 1), current_period_end: PERIOD_END });
        }
        if (body.has('cancel_at_period_end')) s.cancel_at_period_end = body.get('cancel_at_period_end') === 'true';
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

test('new organizations start on DEFAULT_PLAN; the price list is public', async () => {
  assert.equal((await plan()).name, FREE);
  const r = await new Client(h.base).req('GET', '/api/v1/billing/plans');
  assert.equal(r.status, 200);
  assert.equal(r.json.enabled, true);
  assert.ok(r.json.plans.some((p: { id: string; monthlyPriceCents: number }) => p.id === proId && p.monthlyPriceCents === 4900));
  assert.ok(!r.json.plans.some((p: { name: string }) => p.name === FREE), 'plans without a Stripe price are not offered');
});

test('checkout creates the customer once and a subscription session for the plan price', async () => {
  const r = await owner.req('POST', `/api/v1/organizations/${orgId}/billing/checkout`, { planId: proId });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.url, 'https://checkout.stripe.test/s');
  const s = calls.find((c) => c.path === '/v1/checkout/sessions')!;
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
// Per-project billing: catalog, checkout with several lines, change of quantity / modules, quotas, modules, concurrency.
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
const evt = (sub: string, type = 'customer.subscription.updated') => ({ id: `evt_${randomUUID()}`, type, data: { object: { id: sub, object: 'subscription' } } });
/** Puts a live subscription at the fake Stripe for the organization and delivers the webhook. */
async function subscribe(o: Org, items: [string, number][], extra: Partial<FakeSub> = {}) {
  await h.owner.query('UPDATE organizations SET stripe_customer_id = $2 WHERE id = $1', [o.id, o.cus]);
  subs.set(o.sub, { id: o.sub, customer: o.cus, status: 'active', currency: 'eur', cancel_at_period_end: false, items: { data: items.map(([price, quantity]) => ({ id: `si_${++itemSeq}`, price: { id: price }, quantity, current_period_end: PERIOD_END })) }, ...extra });
  assert.equal((await webhook(evt(o.sub))).status, 200);
}
const bill = async (o: Org) => (await o.c.req('GET', o.url)).json;
const row = async (o: Org) => (await h.owner.query('SELECT paid_projects, billing_modules, billing_currency, retained_paid_projects, retained_modules, retained_until, billing_status, cancel_at_period_end FROM organizations WHERE id = $1', [o.id])).rows[0];
const patch = (o: Org, body: object) => o.c.req('PATCH', `${o.url}/subscription`, body);
const updatesOf = (sub: string) => calls.filter((c) => c.method === 'POST' && c.path === `/v1/subscriptions/${sub}`);
const makeProject = (o: Org, name: string, extra: object = {}) => o.c.req('POST', '/api/v1/projects', { name, ...extra });

test('catalog: public, every module key listed, prices and currencies read from Stripe; yearly, tiered and archived prices are not sold', async () => {
  for (const [k, p] of [['project', P.projectEur], ['project', P.projectUsd], ['sso', P.ssoEur], ['ai_replay', P.aiEur], ['ai_replay', P.aiUsd], ['s3_export', P.yearly], ['extended_replay', P.tiered], ['audit_log_advanced', P.archived]] as const) await register(k, p);
  const r = await new Client(h.base).req('GET', '/api/v1/billing/catalog');
  assert.equal(r.status, 200, r.text);
  const c = r.json;
  assert.equal(c.enabled, true);
  assert.deepEqual(c.currencies, ['eur', 'usd']);
  assert.equal(c.defaultCurrency, 'eur');
  assert.deepEqual(c.free, { projects: 1, limits: { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 524_288_000 } });
  assert.deepEqual(c.project.limitsPerProject, { events_per_month: 200_000, replay_sessions_per_month: 500, replay_bytes_per_month: 2_147_483_648 });
  assert.deepEqual(c.project.prices, { eur: { unitAmount: 500, interval: 'month' }, usd: { unitAmount: 600, interval: 'month' } });
  assert.deepEqual(c.modules.map((m: { key: string }) => m.key), ['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced']);
  const by = Object.fromEntries(c.modules.map((m: { key: string; prices: unknown; name: string; description: string }) => [m.key, m]));
  assert.deepEqual(by.sso.prices, { eur: { unitAmount: 2900 } });
  assert.deepEqual(by.ai_replay.prices, { eur: { unitAmount: 1900 }, usd: { unitAmount: 2100 } });
  for (const k of ['extended_replay', 's3_export', 'audit_log_advanced']) assert.deepEqual(by[k].prices, {}, `${k}: price not sellable`);
  assert.ok(by.sso.name && by.sso.description);
  const stored = (await h.owner.query('SELECT stripe_price_id, active, currency, unit_amount FROM billing_prices WHERE stripe_price_id = ANY($1)', [[P.yearly, P.tiered, P.archived]])).rows;
  assert.ok(stored.every((s: { active: boolean }) => !s.active));
});

test('catalog: a Stripe outage keeps the stored prices and does not break the public endpoint; a stale price is refreshed in the background', async () => {
  await register('extended_replay', P.extraEur);
  forcedStatus.set(`GET /v1/prices/${P.extraEur}`, 500);
  try {
    const r = await new Client(h.base).req('GET', '/api/v1/billing/catalog');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.modules.find((m: { key: string }) => m.key === 'extended_replay').prices, {}, 'price never read: left out, not invented');
  } finally { forcedStatus.delete(`GET /v1/prices/${P.extraEur}`); }
  // Stripe is back; the 30 s back-off after a failure is bypassed through the operator route that forces a read.
  const ok = await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'extended_replay', stripePriceId: `price_dup_${run}` });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.currency, null, 'unknown at Stripe: stays unread');
  await operator.req('DELETE', `/api/v1/operator/billing/prices/price_dup_${run}`);
  (h.app.get((await import('../billing/billing.service.js')).BillingService) as unknown as { lastPriceFailure: number }).lastPriceFailure = 0; // the back-off after the outage above
  (fakePrices.get(P.ssoEur) as { unit_amount: number }).unit_amount = 3100;
  await h.owner.query(`UPDATE billing_prices SET refreshed_at = now() - interval '2 hours' WHERE stripe_price_id = $1`, [P.ssoEur]);
  const stale = await new Client(h.base).req('GET', '/api/v1/billing/catalog');
  assert.equal(stale.status, 200);
  let amount = 0;
  for (let i = 0; i < 40 && amount !== 3100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    amount = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.modules.find((m: { key: string }) => m.key === 'sso').prices.eur?.unitAmount;
  }
  assert.equal(amount, 3100, 'the new amount comes from Stripe, nothing typed in');
  (fakePrices.get(P.ssoEur) as { unit_amount: number }).unit_amount = 2900;
  await h.owner.query(`UPDATE billing_prices SET refreshed_at = NULL WHERE stripe_price_id = $1`, [P.ssoEur]);
  assert.equal((await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json.modules.find((m: { key: string }) => m.key === 'sso').prices.eur.unitAmount, 2900);
});

test('operator: allowances are tunable in the database, validated, and reach the catalog at once', async () => {
  assert.equal((await new Client(h.base).req('PATCH', '/api/v1/operator/billing/settings', {})).status, 401);
  assert.equal((await owner.req('PATCH', '/api/v1/operator/billing/settings', {})).status, 403, 'not an operator');
  for (const bad of [{ freeLimits: { bogus: 1 } }, { freeLimits: { events_per_month: -1 } }, { projectLimits: { events_per_month: 1.5 } }, { defaultCurrency: 'euro' }]) {
    assert.equal((await operator.req('PATCH', '/api/v1/operator/billing/settings', bad)).status, 400, JSON.stringify(bad));
  }
  const before = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json;
  try {
    const r = await operator.req('PATCH', '/api/v1/operator/billing/settings', { freeLimits: { events_per_month: 777 }, defaultCurrency: 'USD' });
    assert.equal(r.status, 200, r.text);
    const c = (await new Client(h.base).req('GET', '/api/v1/billing/catalog')).json;
    assert.deepEqual(c.free.limits, { events_per_month: 777 }, 'an absent key is unlimited');
    assert.equal(c.defaultCurrency, 'usd');
    const o = await hostedOrg('tune');
    assert.equal((await bill(o)).limits.events_per_month, 777);
    assert.equal((await bill(o)).limits.replay_sessions_per_month, undefined, 'unlimited');
  } finally {
    await operator.req('PATCH', '/api/v1/operator/billing/settings', { freeLimits: before.free.limits, projectLimits: before.project.limitsPerProject, defaultCurrency: before.defaultCurrency });
  }
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'nope', stripePriceId: 'price_x1' })).status, 400);
  assert.equal((await operator.req('POST', '/api/v1/operator/billing/prices', { productKey: 'sso', stripePriceId: P.ssoEur })).status, 409, 'already registered');
  assert.equal((await operator.req('DELETE', '/api/v1/operator/billing/prices/price_ghost')).status, 404);
});

test('free organization: 1 project, the free allowance, no module; the status carries the new fields', async () => {
  const o = await hostedOrg('free');
  const b = await bill(o);
  assert.equal(b.paidProjects, 0);
  assert.deepEqual(b.modules, []);
  assert.equal(b.currency, 'eur');
  assert.deepEqual(b.limits, { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 524_288_000 });
  assert.equal(b.usage.projects, 0);
  assert.equal(b.usage.events, 0);
  assert.equal(b.pendingChange, null);
  assert.ok(Array.isArray(b.plans) && b.enabled === true && 'status' in b && 'currentPeriodEnd' in b && 'cancelAtPeriodEnd' in b && 'hasCustomer' in b, 'existing fields kept');
  assert.equal((await makeProject(o, 'one')).status, 201);
  const second = await makeProject(o, 'two');
  assert.equal(second.status, 429);
  assert.match(second.text, /billing page/);
  assert.equal((await bill(o)).usage.projects, 1);
});

test('checkout: refuses nothing to buy, unknown currency or module, a module without price in that currency, absurd quantities', async () => {
  const o = await hostedOrg('co-bad');
  const post = (body: object) => o.c.req('POST', `${o.url}/checkout`, body);
  const before = calls.length;
  for (const [body, re] of [
    [{ currency: 'eur', paidProjects: 0, modules: [] }, /Nothing to subscribe/],
    [{}, /Nothing to subscribe/],
    [{ currency: 'gbp', paidProjects: 1 }, /not offered/],
    [{ currency: 'eur', paidProjects: 1, modules: ['teleport'] }, /Unknown module/],
    [{ currency: 'eur', paidProjects: 0, modules: ['sso', 'ai_replay', 's3_export'] }, /no price in eur/],
    [{ currency: 'usd', paidProjects: 0, modules: ['sso'] }, /no price in usd/],
    [{ currency: 'eur', paidProjects: 1001 }, /paidProjects/],
    [{ currency: 'eur', paidProjects: -1 }, /paidProjects/],
    [{ currency: 'eur', paidProjects: 1.5 }, /paidProjects/],
    [{ currency: 'eur', paidProjects: 1, modules: 'sso' }, /modules/],
  ] as [object, RegExp][]) {
    const r = await post(body);
    assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status} ${r.text}`);
    assert.match(r.text, re, JSON.stringify(body));
  }
  assert.equal(calls.slice(before).filter((c) => c.path === '/v1/checkout/sessions').length, 0, 'Stripe never saw a refused order');
});

test('checkout: several lines (projects quantity + modules) in the chosen currency, then the webhook grants them', async () => {
  const o = await hostedOrg('co');
  const r = await o.c.req('POST', `${o.url}/checkout`, { currency: 'EUR', paidProjects: 2, modules: ['sso', 'ai_replay', 'sso'] });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.url, 'https://checkout.stripe.test/s');
  const s = calls.filter((c) => c.path === '/v1/checkout/sessions').at(-1)!;
  assert.equal(s.body.get('line_items[0][price]'), P.projectEur);
  assert.equal(s.body.get('line_items[0][quantity]'), '2');
  assert.equal(s.body.get('line_items[1][price]'), P.ssoEur);
  assert.equal(s.body.get('line_items[2][price]'), P.aiEur);
  assert.equal(s.body.get('line_items[3][price]'), null, 'a module asked twice is one line');
  assert.equal(s.body.get('client_reference_id'), o.id);
  // modules only, no paid project: no project line
  const m = await o.c.req('POST', `${o.url}/checkout`, { currency: 'usd', modules: ['ai_replay'] });
  assert.equal(m.status, 201, m.text);
  const ms = calls.filter((c) => c.path === '/v1/checkout/sessions').at(-1)!;
  assert.equal(ms.body.get('line_items[0][price]'), P.aiUsd);
  assert.equal(ms.body.get('line_items[1][price]'), null);

  await subscribe(o, [[P.projectEur, 2], [P.ssoEur, 1], [P.aiEur, 1]]);
  const b = await bill(o);
  assert.equal(b.paidProjects, 2);
  assert.deepEqual(b.modules, ['ai_replay', 'sso']);
  assert.equal(b.currency, 'eur');
  assert.equal(b.status, 'active');
  assert.equal(b.pendingChange, null);
  assert.equal(b.limits.events_per_month, 50_000 + 2 * 200_000);
  assert.equal(b.limits.replay_sessions_per_month, 100 + 2 * 500);
  assert.equal(b.limits.replay_bytes_per_month, 524_288_000 + 2 * 2_147_483_648);
  for (const n of ['a', 'b', 'c']) assert.equal((await makeProject(o, n)).status, 201, `project ${n}: 1 free + 2 paid`);
  assert.equal((await makeProject(o, 'd')).status, 429, 'the fourth is over the limit');
  assert.equal((await h.owner.query('SELECT 1 FROM audit_log WHERE organization_id = $1 AND action = $2', [o.id, 'billing.subscription.sync'])).rowCount, 1);
  assert.equal((await o.c.req('POST', `${o.url}/checkout`, { currency: 'eur', paidProjects: 1 })).status, 409, 'already subscribed: change it instead');
  // currency locked after the first subscription
  const hp = await h.owner.query('SELECT billing_currency FROM organizations WHERE id = $1', [o.id]);
  assert.equal(hp.rows[0].billing_currency, 'eur');
});

test('change: an increase is invoiced now and entitled at once; a decrease changes Stripe at once without credit but entitlements last until the period end', async () => {
  const o = await hostedOrg('chg');
  await subscribe(o, [[P.projectEur, 2], [P.ssoEur, 1], [P.aiEur, 1]]);
  for (const n of ['a', 'b', 'c']) assert.equal((await makeProject(o, n)).status, 201);
  // increase + added module
  const up = await patch(o, { currency: 'eur', paidProjects: 4, modules: ['sso', 'ai_replay'] });
  assert.equal(up.status, 200, up.text);
  assert.match(up.json.url, /^https?:\/\//);
  assert.equal((await bill(o)).paidProjects, 4);
  const upCall = updatesOf(o.sub).at(-1)!;
  assert.equal(upCall.body.get('proration_behavior'), 'always_invoice');
  assert.equal(upCall.body.get('payment_behavior'), 'error_if_incomplete');
  assert.equal(upCall.body.get('items[0][quantity]'), '4');
  // decrease: 4 → 1 project, ai_replay removed
  const n0 = updatesOf(o.sub).length;
  const down = await patch(o, { paidProjects: 1, modules: ['sso'] });
  assert.equal(down.status, 200, down.text);
  const downCalls = updatesOf(o.sub).slice(n0);
  assert.equal(downCalls.length, 1, 'only removals/decreases: one call');
  assert.equal(downCalls[0].body.get('proration_behavior'), 'none', 'no refund, no credit');
  assert.equal(subs.get(o.sub)!.items.data.find((i) => i.price.id === P.projectEur)!.quantity, 1, 'Stripe already bills the lower quantity from the next invoice');
  assert.ok(!subs.get(o.sub)!.items.data.some((i) => i.price.id === P.aiEur));
  // still entitled to what was paid for
  let b = await bill(o);
  assert.equal(b.paidProjects, 4);
  assert.deepEqual(b.modules, ['ai_replay', 'sso']);
  assert.deepEqual(b.pendingChange, { paidProjects: 1, modules: ['sso'], effectiveAt: new Date(PERIOD_END * 1000).toISOString() });
  assert.equal(b.limits.events_per_month, 50_000 + 4 * 200_000);
  assert.equal((await makeProject(o, 'd')).status, 201, 'the 4th and 5th projects are still allowed this period');
  assert.equal((await makeProject(o, 'e')).status, 201);
  // a replayed webhook must not erase the retained values
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await bill(o)).paidProjects, 4);
  // period end passes (no new webhook needed): the lower values apply, projects are kept but nothing new can be created
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  b = await bill(o);
  assert.equal(b.paidProjects, 1);
  assert.deepEqual(b.modules, ['sso']);
  assert.equal(b.pendingChange, null);
  assert.equal(b.limits.events_per_month, 50_000 + 200_000);
  assert.equal(b.usage.projects, 5, 'no project is deleted');
  assert.equal((await makeProject(o, 'f')).status, 429);
  const { EntitlementsService } = await import('../billing/entitlements.service.js');
  const ent = h.app.get(EntitlementsService);
  assert.equal(await ent.hasModule(o.id, 'sso'), true);
  assert.equal(await ent.hasModule(o.id, 'ai_replay'), false, 'removed module is gone after the period end');
  // the renewal webhook (new period) keeps the stored values consistent
  for (const it of subs.get(o.sub)!.items.data) it.current_period_end = PERIOD_END + 2_592_000;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await row(o)).retained_until, null);
  assert.equal((await bill(o)).paidProjects, 1);
});

test('change: a decrease then an increase back within the period never lowers below what is paid now', async () => {
  const o = await hostedOrg('updown');
  await subscribe(o, [[P.projectEur, 5]]);
  assert.equal((await patch(o, { paidProjects: 2 })).status, 200);
  assert.equal((await bill(o)).paidProjects, 5);
  assert.equal((await patch(o, { paidProjects: 3 })).status, 200, 'a second, smaller decrease');
  assert.equal((await bill(o)).paidProjects, 5, 'the highest paid-for value holds until the period end');
  assert.equal((await patch(o, { paidProjects: 6 })).status, 200);
  const b = await bill(o);
  assert.equal(b.paidProjects, 6);
  assert.equal(b.pendingChange, null, 'higher than before: nothing left to wait for');
  assert.equal((await row(o)).retained_until, null);
});

test('change: 0 paid projects and no module ends the subscription at the period end; picking something again resumes it', async () => {
  const o = await hostedOrg('zero');
  await subscribe(o, [[P.projectEur, 2], [P.ssoEur, 1]]);
  const r = await patch(o, { paidProjects: 0, modules: [] });
  assert.equal(r.status, 200, r.text);
  const last = updatesOf(o.sub).at(-1)!;
  assert.equal(last.body.get('cancel_at_period_end'), 'true');
  assert.equal(last.body.get('proration_behavior'), 'none');
  assert.equal(subs.get(o.sub)!.items.data.length, 2, 'lines untouched: a subscription cannot be empty');
  let b = await bill(o);
  assert.equal(b.cancelAtPeriodEnd, true);
  assert.equal(b.paidProjects, 2, 'paid until the period end');
  assert.deepEqual(b.modules, ['sso']);
  // changed my mind
  assert.equal((await patch(o, { paidProjects: 2, modules: ['sso'] })).status, 200);
  assert.equal(subs.get(o.sub)!.cancel_at_period_end, false);
  assert.equal((await bill(o)).cancelAtPeriodEnd, false);
  // the period ends: Stripe deletes the subscription
  subs.get(o.sub)!.status = 'canceled';
  assert.equal((await webhook(evt(o.sub, 'customer.subscription.deleted'))).status, 200);
  b = await bill(o);
  assert.equal(b.paidProjects, 0);
  assert.deepEqual(b.modules, []);
  assert.equal(b.status, 'canceled');
  assert.equal(b.limits.events_per_month, 50_000);
  assert.equal(b.currency, 'eur', 'the currency stays: Stripe locks the customer to it');
  assert.equal((await row(o)).retained_until, null, 'a cancelled subscription keeps nothing');
  const { EntitlementsService } = await import('../billing/entitlements.service.js');
  assert.equal(await h.app.get(EntitlementsService).hasModule(o.id, 'sso'), false);
  assert.equal((await patch(o, { paidProjects: 1 })).status, 409, 'no live subscription: subscribe first');
  assert.equal((await o.c.req('POST', `${o.url}/checkout`, { currency: 'usd', paidProjects: 1 })).status, 409, 'cannot change currency after a subscription');
  assert.equal((await o.c.req('POST', `${o.url}/checkout`, { currency: 'eur', paidProjects: 1 })).status, 201, 'same currency: subscribe again');
});

test('change: only modules left removes the project line; only projects removes the modules; each is validated first', async () => {
  const o = await hostedOrg('mix');
  await subscribe(o, [[P.projectEur, 3], [P.ssoEur, 1]]);
  assert.equal((await patch(o, { paidProjects: 0, modules: ['sso', 'ai_replay'] })).status, 200);
  assert.deepEqual(subs.get(o.sub)!.items.data.map((i) => i.price.id).sort(), [P.aiEur, P.ssoEur].sort());
  assert.equal((await bill(o)).paidProjects, 3, 'the project line is paid until the period end');
  const calls0 = calls.length;
  for (const [body, status] of [
    [{ currency: 'usd', paidProjects: 1 }, 409],
    [{ paidProjects: 1, modules: ['teleport'] }, 400],
    [{ paidProjects: 1, modules: ['s3_export'] }, 400],
    [{ paidProjects: 5000 }, 400],
  ] as [object, number][]) assert.equal((await patch(o, body)).status, status, JSON.stringify(body));
  assert.equal(calls.slice(calls0).filter((c) => c.method === 'POST').length, 0, 'nothing reached Stripe');
  assert.equal((await patch(o, { paidProjects: 1, modules: [] })).status, 200);
  assert.deepEqual(subs.get(o.sub)!.items.data.map((i) => i.price.id), [P.projectEur]);
});

test('change: Stripe refusing the payment is a 402, any other Stripe failure a 502, and the local state does not move', async () => {
  const o = await hostedOrg('fail');
  await subscribe(o, [[P.projectEur, 1]]);
  for (const [status, expected] of [[402, 402], [500, 502]] as const) {
    forcedStatus.set(`POST /v1/subscriptions/${o.sub}`, status);
    try { assert.equal((await patch(o, { paidProjects: 3 })).status, expected, `Stripe ${status}`); } finally { forcedStatus.delete(`POST /v1/subscriptions/${o.sub}`); }
    assert.equal((await bill(o)).paidProjects, 1);
  }
  assert.equal((await patch(o, { paidProjects: 3 })).status, 200);
  assert.equal((await bill(o)).paidProjects, 3);
});

test('only the owner changes the subscription: an API key, a member and an anonymous caller are refused before Stripe', async () => {
  const o = await hostedOrg('perm');
  await subscribe(o, [[P.projectEur, 1]]);
  const project = (await makeProject(o, 'k')).json.id as string;
  const key = (await o.c.req('POST', `/api/v1/projects/${project}/api-keys`, { name: 'all', scopes: ['read', 'write'] })).json.secret as string;
  const bearer = new Client(h.base, { authorization: `Bearer ${key}` });
  const n0 = calls.length;
  const r = await bearer.req('PATCH', `${o.url}/subscription`, { paidProjects: 9 });
  assert.ok(r.status === 403 || r.status === 404, `${r.status} ${r.text}`);
  assert.equal((await new Client(h.base).req('PATCH', `${o.url}/subscription`, { paidProjects: 9 })).status, 401);
  assert.ok([403, 404].includes((await owner.req('PATCH', `${o.url}/subscription`, { paidProjects: 9 })).status), 'another organization\'s owner');
  assert.equal(calls.length, n0);
  assert.equal((await bill(o)).paidProjects, 1);
});

test('lines Stripe sends that match nothing in the catalog grant nothing; a plan-less unknown subscription falls back to the free offer', async () => {
  const o = await hostedOrg('unk');
  await subscribe(o, [[P.projectEur, 1], [P.unknown, 1]]);
  let b = await bill(o);
  assert.equal(b.paidProjects, 1);
  assert.deepEqual(b.modules, []);
  const o2 = await hostedOrg('unk2');
  await subscribe(o2, [[P.unknown, 1]]);
  b = await bill(o2);
  assert.equal(b.status, 'active');
  assert.equal(b.paidProjects, 0);
  assert.equal(b.limits.events_per_month, 50_000);
});

test('concurrent webhooks and changes are serialized per organization and end on the Stripe state', async () => {
  const o = await hostedOrg('race');
  await subscribe(o, [[P.projectEur, 1]]);
  getDelayMs = 25;
  try {
    const item = () => subs.get(o.sub)!.items.data[0];
    const burst = [1, 2, 3, 4, 5, 6].map(async (i) => {
      if (i === 3) item().quantity = 3;
      if (i === 5) item().quantity = 5;
      return webhook(evt(o.sub));
    });
    const results = await Promise.all(burst);
    assert.ok(results.every((r) => r.status === 200));
    assert.equal(subs.get(o.sub)!.items.data[0].quantity, 5);
    await webhook(evt(o.sub)); // settles on the final Stripe state
    assert.equal((await row(o)).paid_projects, 5);
    // two changes and a webhook at the same time: one after the other, never interleaved
    const [a, b, w] = await Promise.all([patch(o, { paidProjects: 7 }), patch(o, { paidProjects: 9 }), webhook(evt(o.sub))]);
    assert.ok([a.status, b.status].every((s) => s === 200), `${a.text} ${b.text}`);
    assert.equal(w.status, 200);
    const finalQty = subs.get(o.sub)!.items.data[0].quantity;
    assert.ok(finalQty === 7 || finalQty === 9);
    assert.equal(subs.get(o.sub)!.items.data.length, 1, 'the line was updated, never duplicated');
    assert.equal((await row(o)).paid_projects, finalQty, 'the mirror equals Stripe');
    // deleted + updated racing: the cancellation wins whatever the arrival order
    subs.get(o.sub)!.status = 'canceled';
    const end = await Promise.all([webhook(evt(o.sub)), webhook(evt(o.sub, 'customer.subscription.deleted')), webhook(evt(o.sub))]);
    assert.ok(end.every((r) => r.status === 200));
    const fin = await row(o);
    assert.equal(fin.billing_status, 'canceled');
    assert.equal(fin.paid_projects, 0);
    assert.deepEqual(fin.billing_modules, []);
  } finally { getDelayMs = 0; }
});

test('organization deletion cancels a per-project subscription at Stripe first, whatever its lines and its pending end', async () => {
  const o = await hostedOrg('purge');
  await subscribe(o, [[P.projectEur, 3], [P.ssoEur, 1]], { cancel_at_period_end: true });
  const { PurgeService } = await import('../retention/purge.service.js');
  assert.equal((await o.c.req('POST', `/api/v1/organizations/${o.id}/deletion`, { graceDays: 1 })).status, 200, 'a subscription that already ends is not renewing: deletion can be scheduled');
  await h.app.get(PurgeService).deleteOrganization(o.id);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === `/v1/subscriptions/${o.sub}`));
  assert.equal(subs.get(o.sub)!.status, 'canceled');
  assert.equal((await h.owner.query('SELECT 1 FROM organizations WHERE id = $1', [o.id])).rowCount, 0);
});

test('modules: the gate answers 402 module_required through HTTP until the module is paid, and follows the subscription (past_due, cancel, removal)', async () => {
  const o = await hostedOrg('mod');
  const { MODULE_GATE } = await import('../modules/gate.js');
  const gate = h.app.get<import('../modules/gate.js').ModuleGate>(MODULE_GATE);
  const body = { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' }; // refused later (https): 400 proves the guard let the call through
  const sso = () => o.c.req('PUT', `/api/v1/organizations/${o.id}/sso`, body);
  const refused = { statusCode: 402, error: 'module_required', module: 'sso', message: 'The "sso" module is not part of this plan or licence' };
  // organization without any subscription
  const none = await sso();
  assert.equal(none.status, 402, none.text);
  assert.deepEqual(none.json, refused);
  // paid
  await subscribe(o, [[P.ssoEur, 1]]);
  assert.equal((await sso()).status, 400);
  assert.equal(await gate.has(o.id, 'sso'), true);
  assert.equal(await gate.has(o.id, 'ai_replay'), false, 'a module that was not bought stays closed');
  await assert.rejects(gate.assert(o.id, 'ai_replay'), (e: any) => e.getStatus() === 402 && e.getResponse().error === 'module_required' && e.getResponse().module === 'ai_replay');
  assert.equal(await gate.has(randomUUID(), 'sso'), false, 'unknown organization');
  assert.equal(await gate.has(null, 'sso'), false, 'no organization: only a licence could grant');
  // card being retried: still on
  subs.get(o.sub)!.status = 'past_due';
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await sso()).status, 400, 'past_due keeps the module');
  // cancelled at period end: kept until the end, then gone
  subs.get(o.sub)!.status = 'active';
  subs.get(o.sub)!.cancel_at_period_end = true;
  assert.equal((await webhook(evt(o.sub))).status, 200);
  assert.equal((await sso()).status, 400, 'cancel at period end: the paid period is honoured');
  subs.get(o.sub)!.status = 'canceled';
  assert.equal((await webhook(evt(o.sub, 'customer.subscription.deleted'))).status, 200);
  assert.equal((await sso()).status, 402, 'subscription over');
  assert.deepEqual((await sso()).json, refused);
});

test('modules: a module removed from the subscription stays until the period end, then answers 402; concurrent requests during a webhook never see a 5xx or a mix', async () => {
  const o = await hostedOrg('modrm');
  const sso = () => o.c.req('PUT', `/api/v1/organizations/${o.id}/sso`, { issuer: 'http://idp.example.com', clientId: 'x', clientSecret: 'y' });
  await subscribe(o, [[P.ssoEur, 1], [P.aiEur, 1]]);
  // removal: the subscription now carries only ai_replay; sso is retained until the period end
  subs.get(o.sub)!.items.data = subs.get(o.sub)!.items.data.filter((it) => it.price.id !== P.ssoEur);
  const burst = await Promise.all([...Array.from({ length: 10 }, () => sso()), webhook(evt(o.sub)), ...Array.from({ length: 10 }, () => sso())]);
  const codes = burst.map((r) => r.status);
  assert.ok(codes.every((c) => c === 200 || c === 400 || c === 402), `unexpected statuses ${codes}`);
  assert.equal((await sso()).status, 400, 'retained until the period end');
  await h.owner.query(`UPDATE organizations SET retained_until = now() - interval '1 second' WHERE id = $1`, [o.id]);
  assert.equal((await sso()).status, 402, 'period over');
});

test('ingestion quotas follow the pool: free allowance, then + per paid project (set in the database)', async () => {
  const o = await hostedOrg('ing');
  const project = (await makeProject(o, 'p', { allowedOrigins: ['https://shop.example.com'] })).json;
  await h.owner.query(`UPDATE billing_settings SET free_limits = '{"events_per_month": 3}', project_limits = '{"events_per_month": 2}' WHERE id = 'default'`);
  const { EntitlementsService } = await import('../billing/entitlements.service.js');
  h.app.get(EntitlementsService).invalidate();
  try {
    const send = async (n: number) => new Client(h.base, { origin: 'https://shop.example.com' }).req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: new Date().toISOString(), batch: Array.from({ length: n }, (_, i) => ({ id: uuid7(), event: '$pageview', ts: new Date().toISOString(), distinct_id: `d${i}` })) });
    assert.equal((await send(1)).status < 300, true);
    const usage = h.app.get((await import('../core/usage.service.js')).UsageService);
    usage.add(o.id, 'events', 3);
    assert.equal((await send(1)).status, 429, 'free allowance (3) reached');
    // one paid project lifts the pool to 5 (the ingestion cache keeps a project context 30 s: read the limits through the status)
    await subscribe(o, [[P.projectEur, 1]]);
    assert.equal((await bill(o)).limits.events_per_month, 5);
  } finally {
    await h.owner.query(`UPDATE billing_settings SET free_limits = '{"events_per_month": 50000, "replay_sessions_per_month": 100, "replay_bytes_per_month": 524288000}', project_limits = '{"events_per_month": 200000, "replay_sessions_per_month": 500, "replay_bytes_per_month": 2147483648}' WHERE id = 'default'`);
    h.app.get(EntitlementsService).invalidate();
  }
});
