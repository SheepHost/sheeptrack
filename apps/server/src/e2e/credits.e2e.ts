// Extra usage paid with credit points: operator settings, the owner's switch, pack purchase through Stripe Checkout (webhook paid / unpaid /
// duplicated / out of order, refunds), ingestion beyond the quotas, conversion of extra usage into points, balance e-mails, operator grants.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';
import { startFakeStripe, type FakeStripe } from './fake-stripe.js';

const run = randomUUID().slice(0, 8);
const WHSEC = 'whsec_credits';
const OPERATOR = `credits-op-${run}@e2e.test`;
const ORIGIN = 'https://shop.example.com';
const MB100 = 100 * 1024 * 1024;
const DEFAULT_PACKS = [{ id: 's', points: 1000, prices: { eur: 1000, usd: 1100 } }, { id: 'm', points: 5500, prices: { eur: 5000, usd: 5500 } }, { id: 'l', points: 12000, prices: { eur: 10000, usd: 11000 } }];
const DEFAULT_RATES = { events_per_1000: 5, replay_session: 2, replay_100mb: 10 };
let h: Harness, stripe: FakeStripe, operator: Client;
let credits: import('../billing/credits.service.js').CreditsService;
let usage: import('../core/usage.service.js').UsageService;
const mails: { to: string; subject: string; text: string }[] = [];

before(async () => {
  stripe = await startFakeStripe();
  process.env.STRIPE_SECRET_KEY = 'sk_test_credits';
  process.env.STRIPE_WEBHOOK_SECRET = WHSEC;
  process.env.STRIPE_API_BASE = stripe.base;
  process.env.OPERATOR_EMAILS = OPERATOR;
  h = await start();
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR, password: 'correct horse battery', organizationName: `credits-op-${run}` })).status, 201);
  await h.owner.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR]);
  credits = h.app.get((await import('../billing/credits.service.js')).CreditsService);
  usage = h.app.get((await import('../core/usage.service.js')).UsageService);
  const { MailerService } = await import('../core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, subject: string, text: string) => { mails.push({ to, subject, text }); };
});
after(async () => {
  await h?.owner.query(`UPDATE billing_settings SET credit_packs = $1, credit_rates = $2, credit_tax_behavior = 'exclusive', tax_enabled = false WHERE id = 'default'`, [JSON.stringify(DEFAULT_PACKS), JSON.stringify(DEFAULT_RATES)]).catch(() => undefined);
  await h?.close(); await stripe?.close();
});
beforeEach(() => { mails.length = 0; });

async function invalidateSettings() { h.app.get((await import('../billing/entitlements.service.js')).EntitlementsService).invalidate(); }
async function webhook(event: object) {
  const { signStripePayload } = await import('../billing/stripe.js');
  const body = JSON.stringify(event);
  return new Client(h.base).req('POST', '/api/v1/billing/webhook', new TextEncoder().encode(body), { 'content-type': 'application/json', 'stripe-signature': signStripePayload(body, WHSEC) });
}
const sessionEvent = (id: string, type = 'checkout.session.completed') => ({ id: `evt_${randomUUID()}`, type, data: { object: { id, object: 'checkout.session', mode: 'payment', subscription: null } } });
const disputeEvent = (dispute: string, type = 'charge.dispute.funds_withdrawn') => ({ id: `evt_${randomUUID()}`, type, data: { object: { id: dispute, object: 'dispute' } } });
const refundEvent = (charge: string) => ({ id: `evt_${randomUUID()}`, type: 'charge.refunded', data: { object: { id: charge, object: 'charge' } } });

/** A paid organization (Premium, billed in `currency`) with small quotas, a project and its public key. */
async function paidOrg(label: string, opts: { limits?: object; currency?: string; plan?: 'premium' | 'enterprise' | 'free'; status?: string } = {}) {
  const o = await signup(h.base, `cr-${label}-${run}`);
  const limits = opts.limits ?? { events_per_month: 10, replay_sessions_per_month: 1, replay_bytes_per_month: 10 * MB100 };
  const plan = (await h.owner.query('INSERT INTO plans (name, limits) VALUES ($1, $2) RETURNING id', [`cr-${randomUUID()}`, JSON.stringify(limits)])).rows[0].id;
  const paid = (opts.plan ?? 'premium') !== 'free';
  await h.owner.query(`UPDATE organizations SET plan_id = $2, stripe_customer_id = $3, stripe_subscription_id = $4, billing_status = $5, billing_plan = $6, billing_currency = $7 WHERE id = $1`,
    [o.orgId, plan, `cus_${o.orgId}`, paid ? `sub_${o.orgId}` : null, paid ? opts.status ?? 'active' : 'none', opts.plan ?? 'premium', opts.currency ?? 'eur']);
  const project = (await o.client.req('POST', '/api/v1/projects', { name: 'p', allowedOrigins: [ORIGIN] })).json;
  await dropConsent(h, project.id);
  return { ...o, url: `/api/v1/organizations/${o.orgId}/billing`, project: project as { id: string; publicKey: string } };
}
type Org = Awaited<ReturnType<typeof paidOrg>>;
const status = async (o: Org) => (await o.client.req('GET', o.url)).json;
const balance = async (o: Org) => Number((await h.owner.query('SELECT credit_balance FROM organizations WHERE id = $1', [o.orgId])).rows[0].credit_balance);
const ledger = async (o: Org) => (await h.owner.query('SELECT kind, points::int AS points, balance_after::int AS balance FROM credit_ledger WHERE organization_id = $1 ORDER BY created_at, id', [o.orgId])).rows;
/** The balance is always the sum of the ledger. */
async function consistent(o: Org) {
  const { rows } = await h.owner.query('SELECT COALESCE(SUM(points), 0)::bigint AS sum FROM credit_ledger WHERE organization_id = $1', [o.orgId]);
  assert.equal(Number(rows[0].sum), await balance(o), 'balance = sum of the ledger');
}
const toggle = (o: Org, enabled: boolean, c = o.client) => c.req('PUT', `${o.url}/credits`, { enabled });
const buy = (o: Org, pack: string, c = o.client) => c.req('POST', `${o.url}/credits/checkout`, { pack });
/** The ingestion keeps a project's context (limits, credits) 30 s: tests that change them drop it. */
async function freshIngest(o: Org) { const { IngestService } = await import('../ingest/ingest.service.js'); (h.app.get(IngestService) as unknown as { projects: { delete(k: string): void } }).projects.delete(o.project.publicKey); }
const send = (o: Org, n: number) => new Client(h.base, { origin: ORIGIN }).req('POST', '/i/v1/events', {
  api_key: o.project.publicKey, sent_at: new Date().toISOString(), batch: Array.from({ length: n }, (_, i) => ({ id: uuid7(), event: '$pageview', ts: new Date().toISOString(), distinct_id: `d${i}` })),
});
/** Buys a pack end to end: Checkout, the customer pays, the webhook arrives. Returns the Checkout session id. */
async function bought(o: Org, pack = 's') {
  const r = await buy(o, pack);
  assert.equal(r.status, 201, r.text);
  const id = r.json.url.split('/').pop()!;
  stripe.complete(id, 'paid');
  assert.equal((await webhook(sessionEvent(id))).status, 200);
  return id;
}

// ---------------------------------------------------------------------------------------------------------------- operator settings

test('operator settings: three default packs and the rates; each invalid value refused with its reason; operator only', async () => {
  const cur = (await operator.req('GET', '/api/v1/operator/billing')).json.settings;
  assert.deepEqual(cur.creditPacks, DEFAULT_PACKS);
  assert.deepEqual(cur.creditRates, DEFAULT_RATES);
  assert.equal(cur.creditTaxBehavior, 'exclusive');
  const patch = (body: object) => operator.req('PATCH', '/api/v1/operator/billing/settings', body);
  for (const [body, msg] of [
    [{ creditPacks: [{ id: 'a', points: 0, prices: { eur: 100 } }] }, /points must be/],
    [{ creditPacks: [{ id: 'a', points: 10, prices: { eur: 10 } }] }, /from 50/],
    [{ creditPacks: [{ id: 'a', points: 10, prices: { eur: 100 } }, { id: 'a', points: 20, prices: { eur: 200 } }] }, /used twice/],
    [{ creditPacks: 'x' }, /array|list/],
    [{ creditRates: { events_per_1000: -1, replay_session: 1, replay_100mb: 1 } }, /events_per_1000/],
    [{ creditRates: { events_per_1000: 1, replay_session: 1 } }, /replay_100mb/],
    [{ creditRates: { ...DEFAULT_RATES, bonus: 1 } }, /unknown rate/],
    [{ creditTaxBehavior: 'sometimes' }, /creditTaxBehavior/],
  ] as const) {
    const r = await patch(body);
    assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status}`);
    assert.match(r.text, msg);
  }
  const other = await signup(h.base, `cr-notop-${run}`);
  const denied = await other.client.req('PATCH', '/api/v1/operator/billing/settings', { creditRates: DEFAULT_RATES });
  assert.ok(denied.status === 403 || denied.status === 404);
  const ok = await patch({ creditPacks: [...DEFAULT_PACKS, { id: 'xl', points: 30000, prices: { eur: 20000 } }], creditTaxBehavior: 'inclusive' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.creditPacks.length, 4);
  assert.deepEqual(ok.json.creditRates, DEFAULT_RATES, 'the rates were not sent: unchanged');
  assert.equal((await patch({ creditPacks: DEFAULT_PACKS, creditTaxBehavior: 'exclusive' })).status, 200);
  await invalidateSettings();
});

// ---------------------------------------------------------------------------------------------------------------- switch

test('switch: owner of a paid plan only; free plan refused with 402 paid_plan_required; admin, viewer and foreign organization refused; audited', async () => {
  const free = await paidOrg('free', { plan: 'free' });
  const r = await toggle(free, true);
  assert.equal(r.status, 402, r.text);
  assert.equal(r.json.error, 'paid_plan_required');
  assert.equal((await toggle(free, false)).status, 200, 'switching off is always allowed');
  const o = await paidOrg('switch');
  const foreign = await signup(h.base, `cr-foreign-${run}`);
  assert.equal((await toggle(o, true, foreign.client)).status, 404);
  // an admin and a viewer of the organization: neither is the owner
  for (const role of ['admin', 'viewer']) {
    const email = `cr-${role}-${randomUUID()}@e2e.test`;
    const v = new Client(h.base);
    assert.equal((await v.req('POST', '/api/v1/auth/signup', { email, password: 'correct horse battery', organizationName: `${role}-${run}` })).status, 201);
    const vid = (await h.owner.query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id;
    await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)`, [vid, o.orgId, role]);
    assert.equal((await v.req('POST', '/api/v1/me/switch-org', { organizationId: o.orgId })).status, 200);
    assert.equal((await toggle(o, true, v)).status, 403, `${role}: not the owner`);
    assert.equal((await buy(o, 's', v)).status, 403, role);
    assert.equal((await v.req('GET', `${o.url}/credits/ledger`)).status, 200, `${role} reads the history`);
    assert.equal((await v.req('GET', o.url)).json.credits.enabled, false, `${role} reads the balance`);
  }
  const on = await toggle(o, true);
  assert.equal(on.status, 200, on.text);
  assert.equal(on.json.enabled, true);
  assert.equal((await status(o)).credits.enabled, true);
  assert.equal((await toggle(o, false)).json.enabled, false);
  const audit = (await h.owner.query(`SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE 'billing.credits.%' ORDER BY ts`, [o.orgId])).rows.map((x: { action: string }) => x.action);
  assert.deepEqual(audit, ['billing.credits.enable', 'billing.credits.disable']);
});

// ---------------------------------------------------------------------------------------------------------------- purchase

test('packs show their price in the default currency until the organization is billed in one', async () => {
  const o = await paidOrg('newcur', { plan: 'free' });
  await h.owner.query('UPDATE organizations SET billing_currency = NULL WHERE id = $1', [o.orgId]);
  const c = (await status(o)).credits;
  assert.equal(c.available, false);
  assert.equal(c.currency, 'eur');
  assert.deepEqual(c.packs.map((p: { amount: number }) => p.amount), DEFAULT_PACKS.map((p) => p.prices.eur));
});

test('purchase: payment-mode Checkout at the operator price in the subscription currency; the client cannot pick a price; snapshot stored', async () => {
  const o = await paidOrg('buy');
  assert.equal((await buy(o, 'nope')).status, 400);
  assert.equal((await o.client.req('POST', `${o.url}/credits/checkout`, { pack: 's', amount: 1 })).status, 400, 'no price from the client');
  const r = await buy(o, 'm');
  assert.equal(r.status, 201, r.text);
  const body = stripe.lastCheckout()!;
  assert.equal(body.mode, 'payment');
  assert.equal(body.customer, `cus_${o.orgId}`);
  assert.deepEqual(body.line_items['0'].price_data, { currency: 'eur', unit_amount: '5000', product_data: { name: 'SheepTrack credits: 5500 points' } });
  assert.equal(body.metadata.kind, 'credits');
  assert.equal(body.metadata.org_id, o.orgId);
  assert.equal(body.automatic_tax, undefined, 'Stripe Tax off');
  assert.equal(body.invoice_creation, undefined, 'no paid post-payment invoice');
  const row = (await h.owner.query('SELECT points::int, amount, currency, status, stripe_session_id FROM credit_purchases WHERE organization_id = $1', [o.orgId])).rows;
  assert.deepEqual(row, [{ points: 5500, amount: 5000, currency: 'eur', status: 'open', stripe_session_id: r.json.url.split('/').pop() }]);
  assert.equal(await balance(o), 0, 'nothing before the payment');
  // usd subscription: the usd price
  const u = await paidOrg('buyusd', { currency: 'usd' });
  assert.equal((await buy(u, 's')).status, 201);
  assert.equal(stripe.lastCheckout()!.line_items['0'].price_data.unit_amount, '1100');
  // a currency with no price for that pack
  const g = await paidOrg('buygbp', { currency: 'gbp' });
  const no = await buy(g, 's');
  assert.equal(no.status, 400);
  assert.match(no.json.message, /no price in gbp/);
});

test('purchase: free plan and lapsed subscription refused (402), foreign organization 404, scheduled deletion 409', async () => {
  const free = await paidOrg('buyfree', { plan: 'free' });
  assert.equal((await buy(free, 's')).json.error, 'paid_plan_required');
  const lapsed = await paidOrg('buylapsed', { status: 'canceled' });
  assert.equal((await buy(lapsed, 's')).status, 402);
  const o = await paidOrg('buyforeign');
  const foreign = await signup(h.base, `cr-f2-${run}`);
  assert.equal((await buy(o, 's', foreign.client)).status, 404);
  await h.owner.query('UPDATE organizations SET deletion_requested_at = now() WHERE id = $1', [o.orgId]);
  assert.equal((await buy(o, 's')).status, 409);
});

test('purchase with Stripe Tax on: automatic tax, address and tax id, and the pack price carries the operator tax behavior', async () => {
  await h.owner.query(`UPDATE billing_settings SET tax_enabled = true, credit_tax_behavior = 'inclusive' WHERE id = 'default'`);
  await invalidateSettings();
  try {
    const o = await paidOrg('buytax');
    assert.equal((await buy(o, 's')).status, 201);
    const body = stripe.lastCheckout()!;
    assert.deepEqual(body.automatic_tax, { enabled: 'true' });
    assert.deepEqual(body.customer_update, { address: 'auto', name: 'auto' });
    assert.equal(body.line_items['0'].price_data.tax_behavior, 'inclusive');
    // Stripe refuses the session (Tax not set up): a 502, the purchase marked failed, nothing to credit
    stripe.state.taxReady = false;
    const r = await buy(o, 'm');
    assert.equal(r.status, 502);
    assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM credit_purchases WHERE organization_id = $1 AND status = 'failed'`, [o.orgId])).rows[0].n, 1);
  } finally {
    stripe.state.taxReady = true;
    await h.owner.query(`UPDATE billing_settings SET tax_enabled = false, credit_tax_behavior = 'exclusive' WHERE id = 'default'`);
    await invalidateSettings();
  }
});

test('webhook paid: the points of the snapshot, once, even with duplicated and concurrent webhooks', async () => {
  const o = await paidOrg('paid');
  const r = await buy(o, 's');
  const id = r.json.url.split('/').pop()!;
  // completed but not paid yet: nothing
  assert.equal((await webhook(sessionEvent(id))).status, 200);
  assert.equal(await balance(o), 0);
  stripe.complete(id, 'paid');
  const all = await Promise.all([1, 2, 3, 4].map(() => webhook(sessionEvent(id))));
  assert.ok(all.every((x) => x.status === 200), all.map((x) => x.text).join());
  assert.equal(await balance(o), 1000);
  assert.equal((await webhook(sessionEvent(id, 'checkout.session.async_payment_succeeded'))).status, 200, 'a later event for the same payment');
  assert.deepEqual(await ledger(o), [{ kind: 'purchase', points: 1000, balance: 1000 }]);
  // the operator changes the pack after the click: the snapshot (1000 points, 10 EUR) is what was paid for
  await consistent(o);
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM audit_log WHERE organization_id = $1 AND action = 'billing.credits.purchase'`, [o.orgId])).rows[0].n, 1);
});

test('webhook unpaid (bank debit): nothing until async_payment_succeeded; async_payment_failed marks it failed; expired closes it', async () => {
  const o = await paidOrg('async');
  const a = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(a, 'unpaid');
  assert.equal((await webhook(sessionEvent(a))).status, 200);
  assert.equal(await balance(o), 0, '3-D Secure or a debit still pending: no points');
  stripe.settle(a);
  assert.equal((await webhook(sessionEvent(a, 'checkout.session.async_payment_succeeded'))).status, 200);
  assert.equal(await balance(o), 1000);
  const b = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(b, 'unpaid');
  assert.equal((await webhook(sessionEvent(b, 'checkout.session.async_payment_failed'))).status, 200);
  const c = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.sessions.get(c)!.status = 'expired';
  assert.equal((await webhook(sessionEvent(c, 'checkout.session.expired'))).status, 200);
  const st = (await h.owner.query('SELECT stripe_session_id AS s, status FROM credit_purchases WHERE organization_id = $1', [o.orgId])).rows;
  assert.deepEqual(Object.fromEntries(st.map((x: { s: string; status: string }) => [x.s, x.status])), { [a]: 'paid', [b]: 'failed', [c]: 'expired' });
  assert.equal(await balance(o), 1000);
  await consistent(o);
});

test('webhook: a session that does not charge the snapshot amount credits nothing; a session of another customer is ignored; bad signature refused', async () => {
  const o = await paidOrg('mismatch');
  const id = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(id, 'paid');
  stripe.sessions.get(id)!.amount_subtotal = 1; // e.g. a session tampered with or a coupon
  assert.equal((await webhook(sessionEvent(id))).status, 200);
  assert.equal(await balance(o), 0);
  assert.equal((await h.owner.query('SELECT status FROM credit_purchases WHERE stripe_session_id = $1', [id])).rows[0].status, 'mismatch');
  // another customer's session pointing at this organization's purchase
  const other = await paidOrg('mismatch2');
  const id2 = (await buy(other, 's')).json.url.split('/').pop()!;
  stripe.complete(id2, 'paid');
  stripe.sessions.get(id2)!.customer = 'cus_somebody_else';
  assert.equal((await webhook(sessionEvent(id2))).status, 200);
  assert.equal(await balance(other), 0);
  const { signStripePayload } = await import('../billing/stripe.js');
  const raw = JSON.stringify(sessionEvent(id2));
  assert.equal((await new Client(h.base).req('POST', '/api/v1/billing/webhook', new TextEncoder().encode(raw), { 'content-type': 'application/json', 'stripe-signature': signStripePayload(raw, 'whsec_wrong') })).status, 400);
});

test('refunds: full and partial refunds take the points back pro rata, replays change nothing, the balance may go negative', async () => {
  const o = await paidOrg('refund');
  const id = await bought(o, 's'); // +1000
  stripe.refund(id, 500); // half
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.equal(await balance(o), 500);
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200, 'replayed');
  assert.equal(await balance(o), 500);
  // spend some, then the rest is refunded: below zero
  usage.add(o.orgId, 'credit_events', 200_000); // 200 units x 5 = 1000 points
  await credits.run();
  assert.equal(await balance(o), -500);
  stripe.refund(id); // the other half
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.equal(await balance(o), -1000);
  assert.deepEqual((await ledger(o)).map((l: { kind: string; points: number }) => [l.kind, l.points]), [['purchase', 1000], ['refund', -500], ['usage', -1000], ['refund', -500]]);
  await consistent(o);
});

test('refund before the paid webhook (out of order): the purchase is credited first, then taken back; a subscription charge is ignored', async () => {
  const o = await paidOrg('order');
  const id = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(id, 'paid');
  stripe.refund(id);
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.deepEqual((await ledger(o)).map((l: { kind: string; points: number }) => [l.kind, l.points]), [['purchase', 1000], ['refund', -1000]]);
  assert.equal((await webhook(sessionEvent(id))).status, 200, 'the late paid webhook');
  assert.equal(await balance(o), 0);
  // a charge of a subscription invoice: no credit session behind it
  stripe.charges.set(`ch_inv_${run}`, { id: `ch_inv_${run}`, object: 'charge', payment_intent: `pi_inv_${run}`, customer: `cus_${o.orgId}`, amount: 1999, amount_refunded: 1999, currency: 'eur', refunded: true });
  assert.equal((await webhook(refundEvent(`ch_inv_${run}`))).status, 200);
  assert.equal(await balance(o), 0);
  await consistent(o);
});

test('disputes: an open or lost dispute takes the points back, a won one gives them back; an inquiry changes nothing; a failed refund gives back', async () => {
  const o = await paidOrg('dispute');
  const id = await bought(o, 'm'); // 5500
  const d = stripe.dispute(id, 'warning_needs_response'); // an inquiry: no money withdrawn
  assert.equal((await webhook(disputeEvent(d.id, 'charge.dispute.created'))).status, 200);
  assert.equal(await balance(o), 5500);
  stripe.dispute(id, 'needs_response');
  assert.equal((await webhook(disputeEvent(d.id))).status, 200);
  assert.equal(await balance(o), 0, 'funds withdrawn: all the points');
  assert.equal((await webhook(disputeEvent(d.id))).status, 200, 'replayed');
  assert.equal(await balance(o), 0);
  stripe.dispute(id, 'won');
  assert.equal((await webhook(disputeEvent(d.id, 'charge.dispute.funds_reinstated'))).status, 200);
  assert.equal(await balance(o), 5500, 'won: the points come back');
  // a partial refund that Stripe reports as failed later (amount_refunded goes down): the points come back too
  stripe.refund(id, 2500);
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.equal(await balance(o), 2750);
  stripe.charges.get(`ch_${id}`)!.amount_refunded = 0;
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.equal(await balance(o), 5500);
  await consistent(o);
});

test('two refund webhooks close together: the newest refund state wins, never an older one read before the lock', async () => {
  const o = await paidOrg('race');
  const id = await bought(o, 'm'); // 5500 points for 50.00
  stripe.refund(id, 1000);
  // The first read (webhook A) answers late with 10.00 refunded; webhook B reads 30.00 and finishes first. A must not apply its
  // older state last (that would give 2200 points back).
  stripe.state.chargeReadDelays = [600];
  try {
    const a = webhook(refundEvent(`ch_${id}`));
    await new Promise((r) => setTimeout(r, 100));
    stripe.refund(id, 2000);
    const b = webhook(refundEvent(`ch_${id}`));
    assert.deepEqual((await Promise.all([a, b])).map((r) => r.status), [200, 200]);
  } finally { stripe.state.chargeReadDelays = []; }
  assert.equal(await balance(o), 5500 - 3300, '30 of 50 refunded: 3300 points taken back');
  assert.equal((await webhook(refundEvent(`ch_${id}`))).status, 200);
  assert.equal(await balance(o), 2200);
  await consistent(o);
});

test('a discounted session credits nothing; a failed bank debit is not shown as open again by a late event', async () => {
  const o = await paidOrg('discount');
  const id = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(id, 'paid');
  stripe.sessions.get(id)!.total_details.amount_discount = 500;
  assert.equal((await webhook(sessionEvent(id))).status, 200);
  assert.equal(await balance(o), 0);
  const f = (await buy(o, 's')).json.url.split('/').pop()!;
  stripe.complete(f, 'unpaid');
  assert.equal((await webhook(sessionEvent(f, 'checkout.session.async_payment_failed'))).status, 200);
  assert.equal((await webhook(sessionEvent(f))).status, 200, 'a late completed/unpaid event');
  assert.equal((await h.owner.query('SELECT status FROM credit_purchases WHERE stripe_session_id = $1', [f])).rows[0].status, 'failed');
});

// ---------------------------------------------------------------------------------------------------------------- ingestion and usage

test('ingestion at the limit: just under and exactly at the quota as before; just over refused without credits, accepted and counted with them', async () => {
  const o = await paidOrg('ingest');
  assert.equal((await send(o, 9)).json.accepted, 9, 'just under');
  assert.equal((await send(o, 1)).json.accepted, 1, 'reaches exactly the quota (10)');
  assert.equal((await send(o, 1)).status, 429, 'just over: refused, credits off');
  await bought(o, 's');
  assert.equal((await toggle(o, true)).status, 200);
  await freshIngest(o);
  const r = await send(o, 3);
  assert.equal(r.status, 202, r.text);
  assert.equal(await usage.current(o.orgId, 'credit_events'), 3, 'counted as extra usage, nothing written per event');
  assert.equal((await status(o)).credits.extra.events, 3);
  // switched off: refused again (once the 30 s ingestion cache is renewed)
  assert.equal((await toggle(o, false)).status, 200);
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 429);
  // the extra usage of the time it was on is still debited (3 events: not a whole unit yet, nothing)
  await credits.run();
  assert.equal(await balance(o), 1000);
});

test('conversion: whole units only, at the rates; nothing twice; the previous month is settled after the change of month', async () => {
  const o = await paidOrg('convert');
  await bought(o, 'm'); // 5500
  usage.add(o.orgId, 'credit_events', 999);
  await credits.run();
  assert.equal(await balance(o), 5500, '999 extra events: not a whole unit');
  usage.add(o.orgId, 'credit_events', 1);
  usage.add(o.orgId, 'credit_replay_sessions', 3);
  usage.add(o.orgId, 'credit_replay_bytes', MB100 * 2 + 5);
  await credits.run();
  assert.equal(await balance(o), 5500 - 5 - 6 - 20);
  await credits.run();
  assert.equal(await balance(o), 5469, 'a second run debits nothing more');
  const usageRow = (await h.owner.query(`SELECT details, period FROM credit_ledger WHERE organization_id = $1 AND kind = 'usage'`, [o.orgId])).rows;
  assert.equal(usageRow.length, 1);
  assert.deepEqual(usageRow[0].details.events, { units: 1, points: 5, amount: 1000 });
  // last month's tail, flushed after the change of month
  const now = new Date();
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString().slice(0, 7);
  await h.owner.query(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1, $2, 'credit_events', 2000)`, [o.orgId, prev]);
  await credits.run(now);
  assert.equal(await balance(o), 5459);
  assert.equal((await h.owner.query(`SELECT period FROM credit_ledger WHERE organization_id = $1 AND kind = 'usage' ORDER BY created_at DESC LIMIT 1`, [o.orgId])).rows[0].period, prev);
  // a change of rates applies to the units not charged yet
  await h.owner.query(`UPDATE billing_settings SET credit_rates = '{"events_per_1000":100,"replay_session":2,"replay_100mb":10}' WHERE id = 'default'`);
  await invalidateSettings();
  try {
    usage.add(o.orgId, 'credit_events', 1000);
    await credits.run();
    assert.equal(await balance(o), 5359);
  } finally {
    await h.owner.query(`UPDATE billing_settings SET credit_rates = $1 WHERE id = 'default'`, [JSON.stringify(DEFAULT_RATES)]);
    await invalidateSettings();
  }
  await consistent(o);
});

test('balance just above zero: the last debit goes below zero, then ingestion stops; at zero nothing goes beyond the quota', async () => {
  const o = await paidOrg('zero', { limits: { events_per_month: 1 } });
  await credits.grant(o.orgId, 3, 'test', randomUUID()); // 3 points
  assert.equal((await toggle(o, true)).status, 200);
  assert.equal((await send(o, 1)).status, 202, 'within the quota');
  await freshIngest(o);
  assert.equal((await send(o, 1000)).status, 202, 'balance 3 > 0: accepted beyond the quota');
  await credits.run(); // 1000 events = 5 points
  assert.equal(await balance(o), -2, 'a small overshoot is accepted');
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 429, 'below zero: blocked');
  assert.equal((await status(o)).credits.usable, false);
  await credits.grant(o.orgId, 2, 'back to zero', randomUUID());
  assert.equal(await balance(o), 0);
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 429, 'exactly zero: blocked');
  await consistent(o);
});

test('replay beyond the quota: sessions and storage go on with credits and count as extra; the project quota still caps', async () => {
  const o = await paidOrg('replay', { limits: { replay_sessions_per_month: 1, replay_bytes_per_month: 1 } });
  const sdk = () => new Client(h.base, { origin: ORIGIN });
  const consent = { id: `c_${randomUUID()}`, version: 1, categories: { analytics: true, replay: true } };
  assert.equal((await sdk().req('POST', '/i/v1/consent', { api_key: o.project.publicKey, consent_id: consent.id, policy_version: 1, choices: { analytics: true, replay: true }, source: 'banner' })).status, 202);
  const chunk = () => gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 2 }] })));
  const upload = (sid: string) => sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${o.project.publicKey}&seq=0`, chunk(), { 'content-type': 'text/plain' });
  assert.equal((await upload(uuid7())).status, 202, 'first session, within the quota');
  assert.equal((await upload(uuid7())).status, 429, 'over the quota without credits');
  await credits.grant(o.orgId, 100, 'test', randomUUID());
  assert.equal((await toggle(o, true)).status, 200);
  await freshIngest(o);
  assert.equal((await upload(uuid7())).status, 202, 'second session on credits');
  assert.equal((await upload(uuid7())).status, 202, 'third');
  assert.equal(await usage.current(o.orgId, 'credit_replay_sessions'), 2);
  assert.ok(await usage.current(o.orgId, 'credit_replay_bytes') > 0);
  await credits.run();
  assert.equal(await balance(o), 100 - 2 * 2, '2 sessions x 2 points; the bytes are far below 100 MB');
  // the project's own quota is a hard cap, credits or not
  await h.owner.query('UPDATE projects SET replay_quota_month = 3 WHERE id = $1', [o.project.id]);
  await freshIngest(o);
  assert.equal((await upload(uuid7())).status, 429);
  await consistent(o);
});

test('broken rates in the database: extra usage is refused (nothing could be debited) until they are fixed', async () => {
  const o = await paidOrg('badrates', { limits: { events_per_month: 1 } });
  await credits.grant(o.orgId, 100, 'test', randomUUID());
  assert.equal((await toggle(o, true)).status, 200);
  assert.equal((await send(o, 1)).status, 202);
  await h.owner.query(`UPDATE billing_settings SET credit_rates = '{"events_per_1000": -1}' WHERE id = 'default'`);
  await invalidateSettings();
  try {
    await freshIngest(o);
    assert.equal((await send(o, 1)).status, 429);
  } finally {
    await h.owner.query(`UPDATE billing_settings SET credit_rates = $1 WHERE id = 'default'`, [JSON.stringify(DEFAULT_RATES)]);
    await invalidateSettings();
  }
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 202);
});

test('lapsed subscription: the points stay but cannot be used; a paid plan back makes them usable again', async () => {
  const o = await paidOrg('lapse', { limits: { events_per_month: 1 } });
  await credits.grant(o.orgId, 500, 'test', randomUUID());
  assert.equal((await toggle(o, true)).status, 200);
  assert.equal((await send(o, 1)).status, 202);
  await h.owner.query(`UPDATE organizations SET billing_status = 'canceled' WHERE id = $1`, [o.orgId]);
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 429);
  const st = (await status(o)).credits;
  assert.deepEqual([st.balance, st.enabled, st.available, st.usable], [500, true, false, false]);
  await h.owner.query(`UPDATE organizations SET billing_status = 'active' WHERE id = $1`, [o.orgId]);
  await freshIngest(o);
  assert.equal((await send(o, 1)).status, 202);
});

// ---------------------------------------------------------------------------------------------------------------- e-mails, grants, history

test('balance e-mails: low under 20 % of the last pack, then zero, once each; a purchase re-arms them', async () => {
  const o = await paidOrg('mails');
  assert.equal((await toggle(o, true)).status, 200);
  await credits.run();
  assert.equal(mails.filter((m) => m.to === o.email).length, 0, 'switched on with an empty balance, never had points: no "used up" mail');
  await bought(o, 's'); // 1000, reference pack 1000
  await credits.run();
  assert.equal(mails.filter((m) => m.to === o.email).length, 0, 'full balance');
  usage.add(o.orgId, 'credit_events', 161_000); // 161 x 5 = 805 → 195 left (19.5 %)
  await credits.run();
  assert.deepEqual(mails.filter((m) => m.to === o.email).map((m) => m.subject), [`${(await orgName(o))}: credit balance low`]);
  await credits.run();
  assert.equal(mails.filter((m) => m.to === o.email).length, 1, 'once');
  usage.add(o.orgId, 'credit_events', 40_000); // 200 points → -5
  await credits.run();
  assert.match(mails.filter((m) => m.to === o.email).at(-1)!.subject, /credits used up/);
  await bought(o, 's'); // back to 995
  await credits.run();
  usage.add(o.orgId, 'credit_events', 160_000); // 800 → 195
  await credits.run();
  assert.equal(mails.filter((m) => m.to === o.email && /low/.test(m.subject)).length, 2, 'warned again after the purchase');
});
const orgName = async (o: Org) => (await h.owner.query('SELECT name FROM organizations WHERE id = $1', [o.orgId])).rows[0].name as string;

test('operator grant: + or - points with a reason, in the history and both journals; validated; operator only', async () => {
  const o = await paidOrg('grant');
  const url = `/api/v1/operator/organizations/${o.orgId}/credits`;
  for (const body of [{ points: 0, reason: 'x' }, { points: 10, reason: '' }, { points: 1.5, reason: 'x' }, { points: 2_000_000_000, reason: 'x' }, { points: 10 }]) {
    assert.equal((await operator.req('POST', url, body)).status, 400, JSON.stringify(body));
  }
  assert.ok([403, 404].includes((await o.client.req('POST', url, { points: 10, reason: 'self' })).status));
  assert.equal((await operator.req('POST', `/api/v1/operator/organizations/${randomUUID()}/credits`, { points: 10, reason: 'x' })).status, 404);
  const r = await operator.req('POST', url, { points: 250, reason: 'Goodwill after an outage' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.balance, 250);
  assert.equal((await operator.req('POST', url, { points: -50, reason: 'Correction' })).json.balance, 200);
  const hist = (await o.client.req('GET', `${o.url}/credits/ledger`)).json.items;
  assert.deepEqual(hist.map((x: { kind: string; points: number; actor: string; details: { reason: string } }) => [x.kind, x.points, x.actor, x.details.reason]), [['grant', -50, 'operator', 'Correction'], ['grant', 250, 'operator', 'Goodwill after an outage']]);
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM operator_audit_log WHERE action = 'operator.organization.credits' AND organization_id = $1`, [o.orgId])).rows[0].n, 2);
  assert.equal((await operator.req('GET', `/api/v1/operator/organizations/${o.orgId}`)).json.credits.balance, 200);
  await consistent(o);
});

test('history: pages of 50, newest first; another organization cannot read it; a bad cursor is refused', async () => {
  const o = await paidOrg('ledger');
  for (let i = 0; i < 55; i++) await credits.grant(o.orgId, 1, `g${i}`, randomUUID());
  const p1 = (await o.client.req('GET', `${o.url}/credits/ledger`)).json;
  assert.equal(p1.items.length, 50);
  assert.equal(p1.items[0].details.reason, 'g54');
  const p2 = (await o.client.req('GET', `${o.url}/credits/ledger?cursor=${p1.nextCursor}`)).json;
  assert.equal(p2.items.length, 5);
  assert.equal(p2.nextCursor, null);
  assert.equal(p2.items[4].details.reason, 'g0');
  assert.equal((await o.client.req('GET', `${o.url}/credits/ledger?cursor=${randomUUID()}`)).status, 400);
  assert.equal((await o.client.req('GET', `${o.url}/credits/ledger?cursor=nope`)).status, 400);
  const other = await signup(h.base, `cr-lg-${run}`);
  assert.equal((await other.client.req('GET', `${o.url}/credits/ledger`)).status, 404);
  // the ledger is append-only for the app role
  await assert.rejects(h.owner.query(`SET ROLE sheeptrack_app; UPDATE credit_ledger SET points = 0 WHERE organization_id = '${o.orgId}'`).finally(() => h.owner.query('RESET ROLE')), /permission denied/);
});

test('deleting the organization deletes its credit history with it', async () => {
  const o = await paidOrg('purge');
  await bought(o, 's');
  const { PurgeService } = await import('../retention/purge.service.js');
  await h.app.get(PurgeService).deleteOrganization(o.orgId);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM credit_ledger WHERE organization_id = $1', [o.orgId])).rows[0].n, 0);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM credit_purchases WHERE organization_id = $1', [o.orgId])).rows[0].n, 0);
});
