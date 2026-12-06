import type { OrgLimits } from '../core/usage.service.js';

/** Premium modules sold on top of the hosted offer: fixed keys, one Stripe price per currency each. */
export const BILLING_MODULE_KEYS = ['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'] as const;
export type BillingModuleKey = (typeof BILLING_MODULE_KEYS)[number];
export const isModuleKey = (k: unknown): k is BillingModuleKey => typeof k === 'string' && (BILLING_MODULE_KEYS as readonly string[]).includes(k);

/** Key of the "additional project" product in billing_products. */
export const PROJECT_PRODUCT = 'project';

/** The three monthly quotas of the contract (`Limits`); absent = unlimited. */
export const QUOTA_KEYS = ['events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month'] as const;
export type QuotaKey = (typeof QUOTA_KEYS)[number];
export type Limits = Partial<Record<QuotaKey, number>>;

/** Statuses during which the paid offer applies (past_due: Stripe is still retrying the card). */
export const PAID = new Set(['active', 'trialing', 'past_due']);

/** Upper bound of paid projects in one request: keeps a typo (or an abuse) out of Stripe. */
export const MAX_PAID_PROJECTS = 1000;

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
  paidProjects: number;
  billingModules: string[];
  retainedPaidProjects: number;
  retainedModules: string[];
  retainedUntil: Date | null;
}
export interface Entitlements { paidProjects: number; modules: BillingModuleKey[] }

/**
 * What the organization is entitled to right now. Outside a paid status: nothing. A decrease (fewer projects, a removed
 * module) is effective at the period end: until then the retained, higher values still count.
 */
export function entitlementsOf(o: EntitlementFields, now = new Date()): Entitlements {
  if (!PAID.has(o.billingStatus)) return { paidProjects: 0, modules: [] };
  const retained = !!o.retainedUntil && o.retainedUntil.getTime() > now.getTime();
  const modules = new Set<string>(o.billingModules);
  if (retained) for (const m of o.retainedModules) modules.add(m);
  return {
    paidProjects: Math.max(o.paidProjects, retained ? o.retainedPaidProjects : 0),
    modules: BILLING_MODULE_KEYS.filter((k) => modules.has(k)),
  };
}

/** Quota of an organization = free allowance + paid projects × per-project allowance; a missing key is unlimited. */
export function quotaFor(free: Limits, perProject: Limits, paidProjects: number): Limits {
  const out: Limits = {};
  for (const k of QUOTA_KEYS) {
    const base = free[k];
    if (base === undefined) continue; // unlimited allowance
    if (paidProjects === 0) { out[k] = base; continue; }
    const extra = perProject[k];
    if (extra === undefined) continue; // a paid project is unlimited on this metric: so is the pool
    out[k] = base + extra * paidProjects;
  }
  return out;
}

/** A plan's explicit values (including null = unlimited) win over the computed ones: negotiated or legacy plans keep working. */
export function mergeLimits(plan: OrgLimits, computed: Limits, paidProjects: number): OrgLimits {
  const out: OrgLimits = { ...plan };
  for (const k of QUOTA_KEYS) {
    if (plan[k] === undefined) {
      if (computed[k] === undefined) delete out[k]; else out[k] = computed[k];
    } else if (plan[k] === null) delete out[k]; // explicit unlimited
  }
  if (plan.projects === undefined) out.projects = 1 + paidProjects; // one free project + the paid ones
  else if (plan.projects === null) delete out.projects;
  return out;
}
