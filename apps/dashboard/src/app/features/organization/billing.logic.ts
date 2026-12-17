import { BillingCatalog, CatalogPlan, Limits, PlanKey, SoldPlan, UsageCounters } from './organization.api';

export const MAX_SEATS = 10_000;
export const DEFAULT_MIN_SEATS = 3;
export const GB = 1024 ** 3;
export const PLAN_ORDER: PlanKey[] = ['free', 'premium', 'enterprise'];

/** Digits after the decimal point for a currency (2 for EUR, 0 for JPY). Unknown code: 2. */
export function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

/** Formats an amount in the smallest unit; never hard-codes a currency. An invalid code falls back to "12.50 XYZ" instead of throwing. */
export function formatMoney(lang: string, currency: string, minor: number): string {
  const d = minorDigits(currency);
  const value = minor / 10 ** d;
  try { return new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(value); }
  catch { return `${value.toFixed(d)} ${currency}`; }
}

/** Seats: an integer between the floor (3, or the members if more) and the maximum; anything else (empty, NaN, 2.7, too low) is corrected. */
export function clampSeats(v: unknown, floor: number): number {
  const n = Math.floor(Number(v));
  const low = Math.min(MAX_SEATS, Math.max(DEFAULT_MIN_SEATS, floor));
  return Number.isFinite(n) ? Math.min(MAX_SEATS, Math.max(low, n)) : low;
}

/** The fewest seats that can be ordered: the server minimum, and never fewer than the current members. */
export const seatFloor = (minSeats: number | undefined, members: number | undefined) => Math.max(minSeats ?? DEFAULT_MIN_SEATS, members ?? 0);

/** Monthly price of a plan in a currency: per seat × seats for Enterprise, flat for Premium. Null = no price in this currency. */
export function planTotal(plan: CatalogPlan | undefined, currency: string, seats: number): number | null {
  const p = plan?.prices[currency];
  if (!p) return null;
  return p.perSeat ? p.unitAmount * seats : p.unitAmount;
}

export const planOf = (catalog: BillingCatalog | null | undefined, key: PlanKey) => catalog?.plans.find((p) => p.key === key);

type ModuleField = 'modules' | 'upcoming';

/** Modules a plan adds to the cheaper one (Enterprise over Premium): shown as "everything in Premium, plus …". `upcoming` = sold but not shipped yet. */
export function extraModules(catalog: BillingCatalog | null | undefined, key: PlanKey, field: ModuleField = 'modules'): string[] {
  const i = PLAN_ORDER.indexOf(key);
  const own = planOf(catalog, key)?.[field] ?? [];
  if (i < 1) return own;
  const below = new Set(planOf(catalog, PLAN_ORDER[i - 1])?.[field] ?? []);
  return own.filter((m) => !below.has(m));
}

/** Every module some plan will include once it ships (the server's `implemented: false` keys), in catalog order. */
export function upcomingModules(catalog: BillingCatalog | null | undefined): string[] {
  return [...new Set((catalog?.plans ?? []).flatMap((p) => p.upcoming ?? []))];
}

export type PlanAction = 'current' | 'subscribe' | 'upgrade' | 'downgrade' | 'seats' | 'keep';

/**
 * What the button of a plan card does. No live subscription: every sold plan is a Checkout. Otherwise the plan of the subscription is
 * "current" (Enterprise: or a seat change when the seats differ), a higher plan is an upgrade (billed now), a lower one a downgrade
 * (applied at the period end). `current` is the plan paid for this period (rights kept after a decrease included), `paid` whether the
 * subscription is live. `pending`: a decrease is scheduled for the period end; choosing what is paid now again is "keep", which cancels
 * that decrease at no charge.
 */
export function planAction(target: SoldPlan, current: PlanKey, paid: boolean, seatsNow: number | null, seatsWanted: number, pending = false): PlanAction {
  if (!paid) return 'subscribe';
  if (target === current) {
    if (target === 'enterprise' && seatsNow !== seatsWanted) return 'seats';
    return pending ? 'keep' : 'current';
  }
  return PLAN_ORDER.indexOf(target) > PLAN_ORDER.indexOf(current) ? 'upgrade' : 'downgrade';
}

/**
 * Is the change invoiced at once? An upgrade, or more seats on the same plan: Stripe bills the prorated difference now. A downgrade or fewer
 * seats waits for the next invoice. `seatsNow` null (no cap yet) counts as 0, so capping seats asks for confirmation too.
 */
export const chargesNow = (act: PlanAction, seatsNow: number | null, seatsWanted: number): boolean =>
  act === 'upgrade' || (act === 'seats' && seatsWanted > (seatsNow ?? 0));

export interface UsageRow { key: 'events' | 'replay_sessions' | 'replay_bytes'; used: number; limit: number | null; pct: number | null; tone: 'ok' | 'warn' | 'danger' }
const ROWS: { key: UsageRow['key']; limit: keyof Limits }[] = [
  { key: 'events', limit: 'events_per_month' }, { key: 'replay_sessions', limit: 'replay_sessions_per_month' }, { key: 'replay_bytes', limit: 'replay_bytes_per_month' },
];

/** Usage against the limits: no limit means no bar (pct null). The bar is capped at 100 %. */
export function usageRows(usage: Partial<UsageCounters> | undefined, limits: Limits | undefined): UsageRow[] {
  return ROWS.map(({ key, limit }) => {
    const used = Math.max(0, Number(usage?.[key]) || 0);
    const lim = limits?.[limit];
    const limitN = typeof lim === 'number' && lim >= 0 ? lim : null;
    const pct = limitN == null ? null : limitN === 0 ? (used > 0 ? 100 : 0) : Math.min(100, (used / limitN) * 100);
    return { key, used, limit: limitN, pct, tone: pct == null ? 'ok' : pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : 'ok' };
  });
}
