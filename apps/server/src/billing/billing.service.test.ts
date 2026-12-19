import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../config.js';
import { BillingService } from './billing.service.js';

/** Serializes callers like pg_advisory_xact_lock(key): one holder per key until its transaction ends. */
class KeyedMutex {
  private tails = new Map<string, Promise<void>>();
  async lock(key: string): Promise<() => void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => { release = r; });
    this.tails.set(key, prev.then(() => mine));
    await prev;
    return release;
  }
}

function setup(opts: { serialize?: boolean } = {}) {
  const org: any = { id: 'o1', stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1', billingStatus: 'active', cancelAtPeriodEnd: false, planId: 'paid', currentPeriodEnd: null };
  const stripe = { status: 'active', customer: 'cus_1', gets: 0, inLock: 0, maxInLock: 0, afterGet: (_n: number) => {} };
  let inTx = false;
  const mutex = new KeyedMutex();
  const audits: string[] = [];
  const dbOps = {
    organization: {
      findUnique: async ({ where }: any) => (where.id === org.id || where.stripeCustomerId === org.stripeCustomerId ? { ...org } : null),
      update: async ({ data }: any) => { Object.assign(org, data); return org; },
      findUniqueOrThrow: async () => ({ deletionRequestedAt: null, ...org }),
    },
    plan: { findUnique: async ({ where }: any) => (where.stripePriceId === 'price_paid' ? { id: 'paid' } : null) },
    billingPrice: { findMany: async () => [] },
  };
  const prisma = {
    ...dbOps,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      let release: (() => void) | undefined;
      const tx = {
        ...dbOps,
        $executeRaw: async (_s: TemplateStringsArray, key: string) => { release = opts.serialize === false ? () => {} : await mutex.lock(key); },
      };
      try { inTx = true; return await fn(tx); } finally { inTx = false; release?.(); }
    },
  };
  const audit = { log: async (_o: string, _a: string, action: string) => { audits.push(action); } };
  const svc = new BillingService(prisma as never, audit as never, { settings: async () => ({ taxEnabled: false }) } as never, {} as never);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    if (String(url).endsWith('/subscriptions/sub_current')) { // the organization's own, still paid subscription
      return new Response(JSON.stringify({ id: 'sub_current', customer: 'cus_1', status: 'active', cancel_at_period_end: false, items: { data: [] } }), { status: 200 });
    }
    const n = ++stripe.gets;
    const lockedNow = inTx;
    if (lockedNow) { stripe.inLock++; stripe.maxInLock = Math.max(stripe.maxInLock, stripe.inLock); }
    const body = { id: 'sub_1', customer: stripe.customer, status: stripe.status, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_paid' } }] } };
    await new Promise((r) => setTimeout(r, 5)); // a network round trip: other syncs run meanwhile
    stripe.afterGet(n);
    if (lockedNow) stripe.inLock--;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  const saved = { stripe: config.stripe, mode: config.tenancyMode };
  (config as any).stripe = { secretKey: 'sk_test', webhookSecret: 'whsec', apiBase: 'https://stripe.test' };
  (config as any).tenancyMode = 'multi';
  const restore = () => { globalThis.fetch = realFetch; (config as any).stripe = saved.stripe; (config as any).tenancyMode = saved.mode; };
  return { svc, org, stripe, audits, restore };
}

test('billing sync: a cancellation that lands between a stale read and the write is not overwritten by the stale "active"', async () => {
  const s = setup();
  try {
    // The first read (A's lookup) still says active, and the subscription is cancelled right after it: A must not write "active".
    s.stripe.afterGet = (n) => { if (n === 1) s.stripe.status = 'canceled'; };
    await Promise.all([s.svc.sync('sub_1'), s.svc.sync('sub_1')]);
    assert.equal(s.org.billingStatus, 'canceled');
    assert.notEqual(s.org.planId, 'paid', 'the paid plan is gone');
  } finally { s.restore(); }
});

test('billing sync: syncs of one organization never overlap their read-and-write section; the state follows Stripe', async () => {
  const s = setup();
  try {
    await Promise.all([s.svc.sync('sub_1'), s.svc.sync('sub_1'), s.svc.sync('sub_1')]);
    assert.equal(s.stripe.maxInLock, 1, 'Stripe is re-read under the lock, one sync at a time');
    assert.equal(s.org.billingStatus, 'active');
    assert.equal(s.stripe.gets, 6, 'one lookup and one locked re-read per sync');
  } finally { s.restore(); }
});

test('billing sync: unknown customer is ignored; an older subscription cannot replace a paid one; audit only on change', async () => {
  const s = setup();
  try {
    s.stripe.customer = 'cus_other';
    await s.svc.sync('sub_1');
    assert.equal(s.org.billingStatus, 'active');
    assert.equal(s.stripe.gets, 1, 'no organization: no locked re-read');

    s.stripe.customer = 'cus_1';
    s.org.stripeSubscriptionId = 'sub_current';
    s.stripe.status = 'canceled'; // sub_1 (old) is cancelled while sub_current is paid
    await s.svc.sync('sub_1');
    assert.equal(s.org.stripeSubscriptionId, 'sub_current');
    assert.equal(s.org.billingStatus, 'active');
    assert.deepEqual(s.audits, []);

    s.org.stripeSubscriptionId = 'sub_1';
    await s.svc.sync('sub_1'); // now it is the current one: applied and audited
    assert.equal(s.org.billingStatus, 'canceled');
    assert.deepEqual(s.audits, ['billing.subscription.sync']);
    await s.svc.sync('sub_1'); // same state again: nothing changed, no second audit
    assert.deepEqual(s.audits, ['billing.subscription.sync']);
  } finally { s.restore(); }
});

test('billing sync (control): without the lock the same syncs do interleave, so the serialization above is what the lock provides', async () => {
  const s = setup({ serialize: false });
  try {
    await Promise.all([s.svc.sync('sub_1'), s.svc.sync('sub_1'), s.svc.sync('sub_1')]);
    assert.ok(s.stripe.maxInLock > 1);
  } finally { s.restore(); }
});

test('checkout: refused with a 409 while a subscription is paid or still `incomplete`, before any Stripe call', async () => {
  const s = setup();
  const prisma = (s.svc as unknown as { prisma: Record<string, any> }).prisma;
  prisma.user = { findUniqueOrThrow: async () => ({ id: 'u1', email: 'a@example.com' }) };
  prisma.plan.findUnique = async () => ({ id: 'paid', name: 'Paid', stripePriceId: 'price_paid' });
  prisma.organization.findUniqueOrThrow = async () => ({ ...s.org });
  try {
    for (const status of ['active', 'trialing', 'past_due']) {
      s.org.billingStatus = status;
      await assert.rejects(s.svc.checkoutPlan('o1', 'paid', 'u1'), (e: any) => e.getStatus() === 409 && /already active.*billing portal/.test(e.message), status);
    }
    // 3-D Secure abandoned: the message says what is pending, points to the portal and says when a new checkout becomes possible.
    s.org.billingStatus = 'incomplete';
    await assert.rejects(s.svc.checkoutPlan('o1', 'paid', 'u1'), (e: any) => e.getStatus() === 409 && /pending/.test(e.message) && /billing portal/.test(e.message) && /24 hours/.test(e.message));
    assert.equal(s.stripe.gets, 0, 'no Stripe request was made');
    assert.deepEqual(s.audits, []);
  } finally { s.restore(); }
});

test('checkout: an `incomplete` status without a subscription id does not block (nothing to double up)', async () => {
  const s = setup();
  const prisma = (s.svc as unknown as { prisma: Record<string, any> }).prisma;
  prisma.user = { findUniqueOrThrow: async () => ({ id: 'u1', email: 'a@example.com' }) };
  prisma.plan.findUnique = async () => ({ id: 'paid', name: 'Paid', stripePriceId: 'price_paid' });
  s.org.billingStatus = 'incomplete';
  s.org.stripeSubscriptionId = null;
  prisma.organization.findUniqueOrThrow = async () => ({ ...s.org });
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response(JSON.stringify({ url: 'https://checkout.stripe.test/s' }), { status: 200 }); }) as typeof fetch;
  try {
    assert.deepEqual(await s.svc.checkoutPlan('o1', 'paid', 'u1'), { url: 'https://checkout.stripe.test/s' });
    assert.ok(calls.some((u) => u.endsWith('checkout/sessions')));
  } finally { globalThis.fetch = realFetch; s.restore(); }
});
