// A local stand-in for the parts of the Stripe API the billing code calls, for e2e files other than billing.e2e.ts (which keeps its own).
// It refuses what Stripe refuses for the parameters this server sends, so a test that passes here is not just echoing the request.
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeSession {
  id: string; object: 'checkout.session'; mode: string; customer: string | null; status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required'; payment_intent: string | null; client_reference_id: string | null;
  metadata: Record<string, string>; amount_subtotal: number | null; amount_total: number | null; currency: string | null; url: string;
  total_details: { amount_discount: number; amount_tax: number };
}
export interface FakeDispute { id: string; object: 'dispute'; charge: string; amount: number; status: string }
export interface FakeCharge { id: string; object: 'charge'; payment_intent: string; customer: string | null; amount: number; amount_refunded: number; currency: string; refunded: boolean }
export interface Call { method: string; path: string; body: URLSearchParams }

/** `a[b][0][c]=x` form bodies back into nested objects (arrays come back as objects keyed "0", "1"…). */
export function formDecode(body: URLSearchParams): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of body) {
    const parts = k.split(/\[|\]\[|\]/).filter((p) => p !== '');
    let cur = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = v;
      else cur = cur[p] ??= {};
    });
  }
  return out;
}

export async function startFakeStripe() {
  const calls: Call[] = [];
  /** `METHOD /path` → status answered instead of the normal reply. */
  const forced = new Map<string, { status: number; message: string }>();
  const prices = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, FakeSession>();
  const charges = new Map<string, FakeCharge>();
  const disputes = new Map<string, FakeDispute>();
  /** Stripe Tax set up in the (fake) account: when false, `automatic_tax` is refused like a real account without a head office address. */
  /** `defaultTaxBehavior`: a default tax behavior is set in the Stripe Tax settings, so prices and price_data without one are accepted. */
  /** `chargeReadDelays`: latency of the next charge reads, one entry per read (then none), to make two webhooks interleave. */
  const state = { taxReady: true, defaultTaxBehavior: true, seq: 0, chargeReadDelays: [] as number[] };
  const customersWithAddress = new Set<string>();
  const prefix = randomUUID().slice(0, 8);

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', async () => {
      const url = new URL(req.url!, 'http://x');
      const path = url.pathname;
      const body = new URLSearchParams(raw);
      calls.push({ method: req.method!, path, body });
      const send = (o: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const fail = (message: string, status = 400) => send({ error: { message, type: 'invalid_request_error' } }, status);
      const f = forced.get(`${req.method} ${path}`);
      if (f) return fail(f.message, f.status);

      if (path === '/v1/customers' && req.method === 'POST') return send({ id: `cus_${body.get('metadata[org_id]')}` });
      const price = /^\/v1\/prices\/(.+)$/.exec(path);
      if (price) return prices.has(price[1]) ? send(prices.get(price[1])) : fail('No such price', 404);

      if (path === '/v1/checkout/sessions' && req.method === 'GET') {
        const q = url.searchParams;
        const list = [...sessions.values()].filter((s) => (!q.get('customer') || s.customer === q.get('customer')) && (!q.get('status') || s.status === q.get('status'))
          && (!q.get('payment_intent') || s.payment_intent === q.get('payment_intent')));
        return send({ object: 'list', data: list, has_more: false });
      }
      if (path === '/v1/checkout/sessions' && req.method === 'POST') {
        const p = formDecode(body);
        const customer: string | null = p.customer ?? null;
        // What Stripe answers for the combinations this server could send.
        if (p.customer_update && !customer) return fail('customer_update can only be used with customer');
        if (p.automatic_tax?.enabled === 'true') {
          if (!state.taxReady) return fail('Stripe Tax has not been activated on your account. Please visit https://stripe.com/docs/tax/set-up to get started.');
          if (customer && !customersWithAddress.has(customer) && p.customer_update?.address !== 'auto' && p.customer_update?.shipping !== 'auto') {
            return fail("Automatic tax calculation in Checkout requires a valid address on the Customer. Add a valid address to the Customer or set either 'customer_update[address]' or 'customer_update[shipping]' to 'auto' to save the address entered in Checkout to the Customer.");
          }
        }
        if (p.tax_id_collection?.enabled === 'true' && customer && p.customer_update?.name !== 'auto') {
          return fail("Tax ID collection requires updating business name on the customer. To enable tax ID collection for an existing customer, please set 'customer_update[name]' to 'auto'.");
        }
        const items = Object.values<any>(p.line_items ?? {});
        if (!items.length) return fail('line_items is required');
        let amount = 0, currency: string | null = null;
        for (const it of items) {
          if (it.price_data) {
            if (p.mode !== 'payment' && !it.price_data.recurring) return fail('price_data without recurring needs mode=payment');
            if (!/^\d+$/.test(it.price_data.unit_amount ?? '') || !it.price_data.currency || !it.price_data.product_data?.name) return fail('invalid price_data');
            if (p.automatic_tax?.enabled === 'true' && !it.price_data.tax_behavior && !state.defaultTaxBehavior) return fail('A tax_behavior is required on price_data when automatic tax is enabled (or set a default in the Stripe Tax settings)');
            amount += Number(it.price_data.unit_amount) * Number(it.quantity ?? 1);
            currency = it.price_data.currency;
          } else if (it.price) {
            const pr = prices.get(it.price);
            if (!pr) return fail(`No such price: '${it.price}'`);
            if (p.automatic_tax?.enabled === 'true' && (pr.tax_behavior ?? 'unspecified') === 'unspecified' && !state.defaultTaxBehavior) {
              return fail(`The price ${it.price} has no tax_behavior: set one on the price or a default in the Stripe Tax settings`);
            }
            amount += Number(pr.unit_amount ?? 0) * Number(it.quantity ?? 1);
            currency = String(pr.currency);
          } else return fail('line item needs price or price_data');
        }
        const id = `cs_test_${prefix}${++state.seq}`; // unique across runs: the e2e database keeps earlier runs' rows
        const s: FakeSession = {
          id, object: 'checkout.session', mode: p.mode, customer, status: 'open', payment_status: 'unpaid', payment_intent: null,
          client_reference_id: p.client_reference_id ?? null, metadata: p.metadata ?? {}, amount_subtotal: amount, amount_total: amount, currency,
          url: `https://checkout.stripe.test/${id}`, total_details: { amount_discount: 0, amount_tax: 0 },
        };
        sessions.set(id, s);
        return send(s);
      }
      const expire = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(path);
      if (expire) {
        const s = sessions.get(expire[1]);
        if (!s) return fail('No such checkout session', 404);
        if (s.status !== 'open') return fail('Only open sessions can be expired');
        s.status = 'expired';
        return send(s);
      }
      const sess = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(path);
      if (sess) return sessions.has(sess[1]) ? send(sessions.get(sess[1])) : fail('No such checkout session', 404);
      const charge = /^\/v1\/charges\/([^/]+)$/.exec(path);
      if (charge) {
        const snapshot = charges.has(charge[1]) ? JSON.parse(JSON.stringify(charges.get(charge[1]))) : null; // the state at read time
        const delay = state.chargeReadDelays.shift();
        if (delay) await new Promise((r) => setTimeout(r, delay));
        return snapshot ? send(snapshot) : fail('No such charge', 404);
      }
      if (path === '/v1/disputes' && req.method === 'GET') return send({ object: 'list', data: [...disputes.values()].filter((d) => d.charge === url.searchParams.get('charge')), has_more: false });
      const disp = /^\/v1\/disputes\/([^/]+)$/.exec(path);
      if (disp) return disputes.has(disp[1]) ? send(disputes.get(disp[1])) : fail('No such dispute', 404);
      if (path === '/v1/billing_portal/sessions') return send({ url: 'https://billing.stripe.test/p' });
      fail(`fake Stripe: ${req.method} ${path} not implemented`, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base, calls, forced, prices, sessions, charges, disputes, state, customersWithAddress,
    /** A card dispute on the charge of a session (`needs_response`, `lost`, `won`, `warning_needs_response`…). */
    dispute(sessionId: string, status: string, amount?: number) {
      const ch = charges.get(`ch_${sessionId}`)!;
      const d: FakeDispute = disputes.get(`dp_${sessionId}`) ?? { id: `dp_${sessionId}`, object: 'dispute', charge: ch.id, amount: amount ?? ch.amount, status };
      d.status = status;
      disputes.set(d.id, d);
      return d;
    },
    /** Last `POST /v1/checkout/sessions` body, decoded. */
    lastCheckout: () => { const c = calls.filter((x) => x.method === 'POST' && x.path === '/v1/checkout/sessions').at(-1); return c ? formDecode(c.body) : undefined; },
    /** The customer goes through the payment page: `paid` (card), or `unpaid` (a bank debit that settles later). */
    complete(id: string, payment: 'paid' | 'unpaid' = 'paid') {
      const s = sessions.get(id)!;
      s.status = 'complete'; s.payment_status = payment; s.payment_intent ??= `pi_${id}`;
      if (payment === 'paid' && !charges.has(`ch_${id}`)) {
        charges.set(`ch_${id}`, { id: `ch_${id}`, object: 'charge', payment_intent: s.payment_intent, customer: s.customer, amount: s.amount_total ?? 0, amount_refunded: 0, currency: s.currency ?? 'eur', refunded: false });
      }
      return s;
    },
    /** A delayed payment method settles (`async_payment_succeeded`). */
    settle(id: string) { return this.complete(id, 'paid'); },
    refund(id: string, amount?: number) {
      const ch = charges.get(`ch_${id}`)!;
      ch.amount_refunded = Math.min(ch.amount, ch.amount_refunded + (amount ?? ch.amount));
      ch.refunded = ch.amount_refunded === ch.amount;
      return ch;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
export type FakeStripe = Awaited<ReturnType<typeof startFakeStripe>>;
