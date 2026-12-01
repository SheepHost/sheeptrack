// FR-ORG-14: self-serve billing against a local fake of the Stripe API (checkout, signed webhook, plan sync, portal, downgrade).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, start, type Harness } from './harness.js';

const run = randomUUID().slice(0, 8);
const WHSEC = 'whsec_e2e';
const FREE = `Free-${run}`, PRICE = `price_pro_${run}`, CUS = `cus_${run}`, SUB = `sub_${run}`;

const calls: { method: string; path: string; body: URLSearchParams }[] = [];
/** `METHOD /path` → HTTP status the fake Stripe answers with instead of its normal reply. */
const forcedStatus = new Map<string, number>();
const subscription = { id: SUB, customer: CUS, status: 'active', cancel_at_period_end: false, items: { data: [{ price: { id: PRICE }, current_period_end: 1_900_000_000 }] } };
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', () => {
    const path = req.url!.split('?')[0];
    calls.push({ method: req.method!, path, body: new URLSearchParams(raw) });
    const send = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const forced = forcedStatus.get(`${req.method} ${path}`);
    if (forced) return send({ error: { message: 'forced failure' } }, forced);
    if (path === '/v1/customers') return send({ id: CUS });
    if (path === '/v1/checkout/sessions') return send({ url: 'https://checkout.stripe.test/s' });
    if (path === '/v1/billing_portal/sessions') return send({ url: 'https://billing.stripe.test/p' });
    if (path === `/v1/subscriptions/${SUB}`) return send(subscription);
    send({ error: { message: 'not found' } }, 404);
  });
});

let h: Harness;
let owner: Client, orgId: string, proId: string;

before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.STRIPE_SECRET_KEY = 'sk_test_e2e';
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  process.env.STRIPE_API_BASE = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.DEFAULT_PLAN = FREE;
  h = await start();
  await h.owner.query(`INSERT INTO plans (name, limits) VALUES ($1, '{"events_per_month": 1000}')`, [FREE]);
  proId = (await h.owner.query(`INSERT INTO plans (name, limits, stripe_price_id, monthly_price_cents) VALUES ($1, '{"events_per_month": 1000000}', $2, 4900) RETURNING id`, [`Pro-${run}`, PRICE])).rows[0].id;
  owner = new Client(h.base);
  const s = await owner.req('POST', '/api/v1/auth/signup', { email: `billing-${run}@e2e.test`, password: 'correct horse battery', organizationName: `billing-${run}` });
  assert.equal(s.status, 201, s.text);
  orgId = (await owner.req('GET', '/api/v1/me')).json.currentOrganizationId;
});
after(async () => { await h?.close(); fake.close(); });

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
