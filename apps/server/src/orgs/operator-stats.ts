import { HttpException, HttpStatus } from '@nestjs/common';

/** Subscription statuses the overview counts one by one; anything else Stripe sends lands in `other`. */
export const SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'canceled'] as const;

export interface MrrOrg {
  billingStatus: string;
  billingCurrency: string | null;
  stripeSubscriptionId: string | null;
  paidProjects: number;
  billingModules: string[];
  plan: { stripePriceId: string | null; monthlyPriceCents: number | null } | null;
}
export interface MrrPrice { productKey: string; currency: string | null; unitAmount: number | null; active: boolean }
export interface Mrr {
  /** Cents, one line per currency: currencies are never added together. */
  byCurrency: { currency: string; amountCents: number; subscriptions: number }[];
  /** Paid subscriptions the estimate could not price (no plan price, no catalog price in the currency). */
  unpriced: number;
}

/**
 * Estimated monthly recurring revenue: the subscriptions in status `active` (trialing and past_due have not paid), each priced
 *  - hosted offer: paid projects x the "project" price + each module's price, in the subscription's currency (the default one when unknown);
 *  - legacy plan subscription (no paid project, no module): the plan's displayed price.
 * It is an estimate from our own mirror: taxes, discounts, coupons, seats, proration and failed payments are not known here.
 */
export function estimateMrr(orgs: MrrOrg[], prices: MrrPrice[], defaultCurrency: string): Mrr {
  const lines = new Map<string, { amountCents: number; subscriptions: number }>();
  let unpriced = 0;
  const unit = (product: string, currency: string) => prices.filter((p) => p.active && p.productKey === product && p.currency === currency && p.unitAmount != null).at(-1)?.unitAmount;
  for (const o of orgs) {
    if (o.billingStatus !== 'active' || !o.stripeSubscriptionId) continue;
    const currency = (o.billingCurrency ?? defaultCurrency).toLowerCase();
    let cents: number | null = null;
    if (o.paidProjects === 0 && o.billingModules.length === 0 && o.plan?.stripePriceId) {
      cents = o.plan.monthlyPriceCents;
    } else if (o.paidProjects > 0 || o.billingModules.length > 0) {
      const project = o.paidProjects ? unit('project', currency) : 0;
      const modules = o.billingModules.map((m) => unit(m, currency));
      if (project != null && modules.every((m) => m != null)) cents = o.paidProjects * project + modules.reduce<number>((s, m) => s + (m as number), 0);
    }
    if (cents == null) { unpriced++; continue; }
    const line = lines.get(currency) ?? { amountCents: 0, subscriptions: 0 };
    line.amountCents += cents; line.subscriptions++;
    lines.set(currency, line);
  }
  return { byCurrency: [...lines].map(([currency, l]) => ({ currency, ...l })).sort((a, b) => b.amountCents - a.amountCents), unpriced };
}

export const ORG_SORTS = ['name', 'createdAt', 'status', 'billingStatus', 'plan', 'members', 'projects'] as const;
export const ORG_STATUS_FILTERS = ['active', 'suspended', 'deleting'] as const;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;

export interface OrgListQuery {
  q: string; sort: (typeof ORG_SORTS)[number]; dir: 'asc' | 'desc'; page: number; pageSize: number;
  status?: (typeof ORG_STATUS_FILTERS)[number]; planId?: string; billingStatus?: string;
}

const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BILLING_STATUS = /^[a-z_]{1,30}$/;

/** Validates the query string of the organization list: 400 with a precise message, never a silent fallback on a typo. */
export function parseOrgListQuery(raw: Record<string, unknown>): OrgListQuery {
  const one = (k: string): string | undefined => {
    const v = raw[k];
    if (v === undefined || v === '') return undefined;
    if (typeof v !== 'string') throw bad(`"${k}" must be a single value`);
    return v;
  };
  const int = (k: string, def: number, min: number, max: number) => {
    const v = one(k);
    if (v === undefined) return def;
    const n = Number(v);
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < min || n > max) throw bad(`"${k}" must be an integer between ${min} and ${max}`);
    return n;
  };
  const sort = (one('sort') ?? 'createdAt') as OrgListQuery['sort'];
  if (!ORG_SORTS.includes(sort)) throw bad(`"sort" must be one of ${ORG_SORTS.join(', ')}`);
  const dir = one('dir') ?? (sort === 'createdAt' ? 'desc' : 'asc');
  if (dir !== 'asc' && dir !== 'desc') throw bad('"dir" must be asc or desc');
  const status = one('status') as OrgListQuery['status'];
  if (status && !ORG_STATUS_FILTERS.includes(status)) throw bad(`"status" must be one of ${ORG_STATUS_FILTERS.join(', ')}`);
  const planId = one('planId');
  if (planId && planId !== 'none' && !UUID.test(planId)) throw bad('"planId" must be a plan id or "none"');
  const billingStatus = one('billingStatus');
  if (billingStatus && !BILLING_STATUS.test(billingStatus)) throw bad('"billingStatus" is not a valid status');
  const q = (one('q') ?? '').trim();
  if (q.length > 100) throw bad('"q" is too long (100 characters at most)');
  return { q, sort, dir, page: int('page', 1, 1, 1_000_000), pageSize: int('pageSize', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE), status, planId, billingStatus };
}

/** Stripe Dashboard links; the mode is read from the key prefix (sk_test_ / rk_test_ = test), never guessed from anything else. */
export function stripeDashboard(secretKey: string | undefined, ids: { customer?: string | null; subscription?: string | null }) {
  const mode = !secretKey ? null : /^[sr]k_test_/.test(secretKey) ? 'test' : /^[sr]k_live_/.test(secretKey) ? 'live' : 'unknown';
  const base = `https://dashboard.stripe.com${mode === 'test' ? '/test' : ''}`;
  return {
    mode,
    customerUrl: ids.customer ? `${base}/customers/${encodeURIComponent(ids.customer)}` : null,
    subscriptionUrl: ids.subscription ? `${base}/subscriptions/${encodeURIComponent(ids.subscription)}` : null,
  };
}
