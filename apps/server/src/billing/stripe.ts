import { createHmac, timingSafeEqual } from 'node:crypto';

/** Pinned so payload shapes do not change under us when the account default moves. */
export const STRIPE_VERSION = '2025-06-30.basil';

/** Stripe's form encoding: nested objects and arrays as `a[b][0]=…`; null/undefined are left out. */
export function formEncode(value: Record<string, unknown>, out = new URLSearchParams(), prefix = ''): URLSearchParams {
  for (const [k, v] of Object.entries(value)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) continue;
    if (typeof v === 'object') formEncode(v as Record<string, unknown>, out, key); // arrays: Object.entries yields "0", "1", …
    else out.append(key, String(v));
  }
  return out;
}

export class StripeError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function stripeRequest<T>(cfg: { secretKey: string; apiBase: string }, method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
  const query = method === 'GET' ? formEncode(params).toString() : '';
  const res = await fetch(`${cfg.apiBase}/v1/${path}${query ? `?${query}` : ''}`, {
    method,
    headers: {
      authorization: `Bearer ${cfg.secretKey}`, 'stripe-version': STRIPE_VERSION, 'content-type': 'application/x-www-form-urlencoded',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: method === 'POST' ? formEncode(params).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) throw new StripeError(res.status, json.error?.message ?? `Stripe HTTP ${res.status}`);
  return json as T;
}

/**
 * `Stripe-Signature: t=<unix>,v1=<hex>[,v1=…]` where v1 = HMAC-SHA256(secret, `${t}.${rawBody}`).
 * Rejects timestamps older (or newer) than `toleranceSec` to block replays.
 */
export function verifyStripeSignature(rawBody: Buffer, header: string | undefined, secret: string, nowMs = Date.now(), toleranceSec = 300): boolean {
  if (!header) return false;
  let t = Number.NaN;
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't') t = Number(v);
    else if (k === 'v1') sigs.push(v);
  }
  if (!Number.isInteger(t) || !sigs.length || Math.abs(nowMs / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return sigs.some((s) => {
    const got = Buffer.from(s, 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** Test/helper counterpart of verifyStripeSignature. */
export const signStripePayload = (rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;

/**
 * Checkout parameters for Stripe Tax (`billing_settings.tax_enabled`), empty when the switch is off so that nothing changes for a seller
 * who collects no tax. Every session of this server passes an existing `customer`, and Stripe then needs:
 *  - `automatic_tax[enabled]`: Stripe computes the tax from the customer's location;
 *  - `billing_address_collection: required` and `customer_update[address]: auto`: the address typed on the payment page is the location,
 *    and it is saved on the customer (Stripe refuses automatic tax for a customer without a valid address otherwise, and the renewals of
 *    a subscription are taxed from the saved address);
 *  - `tax_id_collection[enabled]` with `customer_update[name]: auto`: a business can enter its VAT number (reverse charge in the EU);
 *    Stripe saves it and the business name on the customer, which it only does for an existing customer when the name may be updated.
 */
export function checkoutTax(enabled: boolean): Record<string, unknown> {
  if (!enabled) return {};
  return {
    automatic_tax: { enabled: true },
    billing_address_collection: 'required',
    tax_id_collection: { enabled: true },
    customer_update: { address: 'auto', name: 'auto' },
  };
}
