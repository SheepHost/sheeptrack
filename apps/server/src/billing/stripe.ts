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
