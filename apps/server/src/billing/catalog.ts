import type { OrgLimits } from '../core/usage.service.js';
import { isImplemented, MODULE_KEYS } from '../modules/keys.js';

/** Premium modules: fixed keys, granted by the plan of the subscription (or by the instance licence outside the hosted offer). */
export const BILLING_MODULE_KEYS = MODULE_KEYS;
export type BillingModuleKey = (typeof BILLING_MODULE_KEYS)[number];
export const isModuleKey = (k: unknown): k is BillingModuleKey => typeof k === 'string' && (BILLING_MODULE_KEYS as readonly string[]).includes(k);

/** The hosted plans, cheapest first. All but free are sold (one Stripe product each); free is what an organization has without a subscription. */
export const PLAN_KEYS = ['free', 'starter', 'premium', 'enterprise'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];
export const SOLD_PLANS = ['starter', 'premium', 'enterprise'] as const;
export type SoldPlan = (typeof SOLD_PLANS)[number];
export const isSoldPlan = (k: unknown): k is SoldPlan => typeof k === 'string' && (SOLD_PLANS as readonly string[]).includes(k);
/** For the error messages: "starter, premium or enterprise". */
export const SOLD_PLANS_TEXT = `${SOLD_PLANS.slice(0, -1).join(', ')} or ${SOLD_PLANS[SOLD_PLANS.length - 1]}`;
const RANK: Record<PlanKey, number> = { free: 0, starter: 1, premium: 2, enterprise: 3 };
export const planRank = (p: PlanKey) => RANK[p];

/**
 * How many projects each plan allows (null = unlimited). Only the creation of a project is refused above the cap: after a move to a
 * smaller plan, the projects above it stay and keep working.
 */
export const PLAN_PROJECTS: Record<PlanKey, number | null> = { free: 1, starter: 5, premium: null, enterprise: null };

/** Plans left out of the public catalog as long as they have no price on sale, so that nobody is shown a plan they cannot buy. */
export const HIDDEN_WITHOUT_PRICE: ReadonlySet<PlanKey> = new Set(['starter']);

/** Plans that can use credit points beyond the quotas. */
export const CREDIT_PLANS: ReadonlySet<PlanKey> = new Set(['premium', 'enterprise']);

const PREMIUM_OFFER: readonly BillingModuleKey[] = [
  'extended_replay',
  's3_export',
  'ai_replay',
  'alerts',
  'scheduled_reports',
  'custom_domain',
  'live_replay',
];
const ENTERPRISE_EXTRA: readonly BillingModuleKey[] = [
  'sso',
  'audit_log_advanced',
  'custom_roles',
  'scim',
];

/** What each plan is sold with, implemented or not. Enterprise = Premium + its own modules. */
export const PLAN_OFFER: Record<PlanKey, readonly BillingModuleKey[]> = {
  free: [],
  starter: [],
  premium: PREMIUM_OFFER,
  enterprise: [...PREMIUM_OFFER, ...ENTERPRISE_EXTRA],
};

/**
 * Modules granted by each plan: its offer, minus the modules with no code yet (`implemented: false` in modules/keys.ts). A subscription
 * created while a module was listed simply stops getting it if it is withdrawn: the lists are read at request time, nothing is stored
 * per subscription.
 */
export const PLAN_MODULES: Record<PlanKey, readonly BillingModuleKey[]> = {
  free: PLAN_OFFER.free.filter(isImplemented),
  starter: PLAN_OFFER.starter.filter(isImplemented),
  premium: PLAN_OFFER.premium.filter(isImplemented),
  enterprise: PLAN_OFFER.enterprise.filter(isImplemented),
};

/** Modules a plan will include once they ship: shown as "coming soon" by the catalog, never granted. */
export const PLAN_UPCOMING: Record<PlanKey, readonly BillingModuleKey[]> = {
  free: PLAN_OFFER.free.filter((k) => !isImplemented(k)),
  starter: PLAN_OFFER.starter.filter((k) => !isImplemented(k)),
  premium: PLAN_OFFER.premium.filter((k) => !isImplemented(k)),
  enterprise: PLAN_OFFER.enterprise.filter((k) => !isImplemented(k)),
};

/** Old per-module products that were part of Premium. They keep mapping to Premium on old subscriptions, whatever the plan lists say now. */
export const LEGACY_PREMIUM_MODULES: readonly string[] = ['ai_replay', 'extended_replay', 's3_export'];

/** Enterprise is billed per seat (= member of the organization), never below this. Enforced by the server, not by the Stripe price. */
export const MIN_SEATS = 3;
/** Upper bound of seats in one request: keeps a typo (or an abuse) out of Stripe. */
export const MAX_SEATS = 10_000;

/** Keys of the `billing_products` rows of the sold plans (key = plan). Older rows (`project`, module keys) are legacy lines. */
export const LEGACY_PROJECT_PRODUCT = 'project';

/** The three monthly quotas of the contract (`Limits`); absent = unlimited. */
export const QUOTA_KEYS = ['events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month'] as const;
export type QuotaKey = (typeof QUOTA_KEYS)[number];
export type Limits = Partial<Record<QuotaKey, number>>;

/** Statuses during which the paid offer applies (past_due: Stripe is still retrying the card). */
export const PAID = new Set(['active', 'trialing', 'past_due']);

/** Keeps the quota keys that hold a real, non-negative number. */
export function pickLimits(raw: unknown): Limits {
  const out: Limits = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const k of QUOTA_KEYS) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}

export interface EntitlementFields {
  billingStatus: string;
  billingPlan: string;
  billingSeats: number;
  retainedPlan: string | null;
  retainedSeats: number;
  retainedUntil: Date | null;
}
export interface Entitlements {
  plan: PlanKey;
  /** Paid seats; null = no cap (free, Starter, Premium, or an old subscription kept as it was). */
  seats: number | null;
  modules: readonly BillingModuleKey[];
}

export const asPlanKey = (v: string | null | undefined): PlanKey => (PLAN_KEYS as readonly string[]).includes(v ?? '') ? (v as PlanKey) : 'free';
const asPlan = asPlanKey;

/**
 * What the organization is entitled to right now. Outside a paid status: nothing. A decrease (Enterprise to Premium, fewer seats)
 * is effective at the period end: until then the retained, higher values still count. A subscription set to end at the period
 * end stays `active` until then, so it keeps its rights up to its last day.
 */
export function entitlementsOf(o: EntitlementFields, now = new Date()): Entitlements {
  if (!PAID.has(o.billingStatus)) return { plan: 'free', seats: null, modules: [] };
  const retained = !!o.retainedUntil && o.retainedUntil.getTime() > now.getTime();
  let plan = asPlan(o.billingPlan), seats = o.billingSeats;
  if (retained) {
    const rp = asPlan(o.retainedPlan);
    if (RANK[rp] > RANK[plan]) { plan = rp; seats = o.retainedSeats; }
    else if (rp === plan) seats = o.retainedSeats === 0 || seats === 0 ? 0 : Math.max(seats, o.retainedSeats);
  }
  return { plan, seats: plan === 'enterprise' && seats > 0 ? seats : null, modules: PLAN_MODULES[plan] };
}

/**
 * Does an order go beyond what the current period is already paid for? `paid` is `entitlementsOf` the organization, so the rights kept
 * after a decrease count as paid. Only an order above them is invoiced at once; anything up to them waits for the next invoice.
 */
export function exceedsPaid(paid: Entitlements, plan: SoldPlan, seats: number): boolean {
  if (RANK[plan] !== RANK[paid.plan]) return RANK[plan] > RANK[paid.plan];
  return plan === 'enterprise' && paid.seats !== null && seats > paid.seats;
}

/**
 * Deadline of the rights kept after a decrease. A retention already running keeps its own deadline: it is the end of the period that
 * was paid for, and a later event (a renewal processed a few seconds early, a moved billing anchor) must never stretch it.
 */
export function retainedDeadline(current: Date | null, periodEnd: Date, now = new Date()): Date {
  return current && current.getTime() > now.getTime() ? current : periodEnd;
}

/** A plan's explicit values (including null = unlimited) win over the computed ones: negotiated or legacy plans keep working. */
export function mergeLimits(plan: OrgLimits, computed: Limits, projects: number | null): OrgLimits {
  const out: OrgLimits = { ...plan };
  for (const k of QUOTA_KEYS) {
    if (plan[k] === undefined) {
      if (computed[k] === undefined) delete out[k]; else out[k] = computed[k];
    } else if (plan[k] === null) delete out[k]; // explicit unlimited
  }
  if (plan.projects === undefined) { if (projects === null) delete out.projects; else out.projects = projects; }
  else if (plan.projects === null) delete out.projects;
  return out;
}
