import { CREDIT_PLANS, entitlementsOf, type EntitlementFields } from './catalog.js';
import type { QuotaMetric } from './mail-text.js';

/** A pack of credit points, priced per currency (smallest unit: cents for EUR). Set by the operator. */
export interface CreditPack { id: string; points: number; prices: Record<string, number> }
/** Points debited per unit of usage beyond the quota. */
export interface CreditRates { events_per_1000: number; replay_session: number; replay_100mb: number }

export const MAX_PACKS = 6;
export const MAX_POINTS = 1_000_000_000;
/** Stripe's smallest charge is around 0.50 in most currencies; a pack must cost at least that, and at most 1 million units of currency. */
export const MIN_PACK_AMOUNT = 50;
export const MAX_PACK_AMOUNT = 100_000_000;
export const MAX_RATE = 1_000_000;
export const RATE_KEYS = ['events_per_1000', 'replay_session', 'replay_100mb'] as const;
export const TAX_BEHAVIORS = ['exclusive', 'inclusive'] as const;

/** org_usage metrics that count the usage accepted beyond a quota because credits were usable (bumped in memory, flushed every 10 s). */
export const CREDIT_METRIC: Record<QuotaMetric, 'credit_events' | 'credit_replay_sessions' | 'credit_replay_bytes'> = {
  events: 'credit_events', replay_sessions: 'credit_replay_sessions', replay_bytes: 'credit_replay_bytes',
};
const RATE_OF: Record<QuotaMetric, keyof CreditRates> = { events: 'events_per_1000', replay_sessions: 'replay_session', replay_bytes: 'replay_100mb' };
/** Size of one rate unit: 1,000 events, 1 session, 100 MB (MiB, as the quotas). */
export const UNIT: Record<QuotaMetric, number> = { events: 1000, replay_sessions: 1, replay_bytes: 100 * 1024 * 1024 };

export class CreditSettingsError extends Error {}

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Validates the operator's packs. Throws CreditSettingsError with a message for the operator. An empty list sells no pack. */
export function parseCreditPacks(raw: unknown): CreditPack[] {
  if (!Array.isArray(raw)) throw new CreditSettingsError('creditPacks must be a list');
  if (raw.length > MAX_PACKS) throw new CreditSettingsError(`at most ${MAX_PACKS} packs`);
  const ids = new Set<string>();
  return raw.map((p, i) => {
    const where = `pack ${i + 1}`;
    if (!p || typeof p !== 'object') throw new CreditSettingsError(`${where}: must be an object`);
    const { id, points, prices } = p as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9_-]{1,20}$/.test(id)) throw new CreditSettingsError(`${where}: id must be 1 to 20 characters among a-z, 0-9, _ and -`);
    if (ids.has(id)) throw new CreditSettingsError(`${where}: id "${id}" is used twice`);
    ids.add(id);
    if (!isInt(points, 1, MAX_POINTS)) throw new CreditSettingsError(`${where}: points must be a whole number from 1 to ${MAX_POINTS}`);
    if (!prices || typeof prices !== 'object' || Array.isArray(prices)) throw new CreditSettingsError(`${where}: prices must be an object { currency: amount }`);
    const out: Record<string, number> = {};
    for (const [cur, amount] of Object.entries(prices)) {
      if (!/^[a-z]{3}$/.test(cur)) throw new CreditSettingsError(`${where}: "${cur}" is not a lower-case ISO currency code`);
      if (!isInt(amount, MIN_PACK_AMOUNT, MAX_PACK_AMOUNT)) throw new CreditSettingsError(`${where}: the ${cur} price must be a whole amount in the smallest unit (cents), from ${MIN_PACK_AMOUNT} to ${MAX_PACK_AMOUNT}`);
      out[cur] = amount;
    }
    if (!Object.keys(out).length) throw new CreditSettingsError(`${where}: give a price in at least one currency`);
    return { id, points, prices: out };
  });
}

export function parseCreditRates(raw: unknown): CreditRates {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CreditSettingsError('creditRates must be an object');
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!(RATE_KEYS as readonly string[]).includes(k)) throw new CreditSettingsError(`unknown rate "${k}"`);
  const out = {} as CreditRates;
  for (const k of RATE_KEYS) {
    if (!isInt(r[k], 0, MAX_RATE)) throw new CreditSettingsError(`rate "${k}" must be a whole number of points from 0 to ${MAX_RATE}`);
    out[k] = r[k] as number;
  }
  return out;
}

/** What is stored, read leniently: a broken row sells nothing and debits nothing rather than failing every request. */
export function storedPacks(raw: unknown): CreditPack[] { try { return parseCreditPacks(raw); } catch { return []; } }
export function storedRates(raw: unknown): CreditRates | null { try { return parseCreditRates(raw); } catch { return null; } }

/** Points for `units` of extra usage of a quota. */
export const pointsFor = (rates: CreditRates, metric: QuotaMetric, units: number) => units * rates[RATE_OF[metric]];
/** Whole rate units in an amount of extra usage (the part of a unit that is not complete yet is not charged). */
export const unitsIn = (metric: QuotaMetric, amount: number) => Math.floor(Math.max(0, amount) / UNIT[metric]);

export interface CreditFields extends EntitlementFields { creditsEnabled: boolean; creditBalance: bigint | number }

/** The plan allows credits: a paid Premium or Enterprise subscription (after a lapse, or a move to Starter, the points stay but cannot be used). */
export const creditsAvailable = (o: EntitlementFields) => CREDIT_PLANS.has(entitlementsOf(o).plan);
/** Ingestion may go beyond the quotas: credits switched on, available, and a positive balance. */
export const creditsUsable = (o: CreditFields) => o.creditsEnabled && creditsAvailable(o) && Number(o.creditBalance) > 0;

/**
 * Balance e-mail state: `zero` at or below 0, `low` under 20 % of the reference pack (the points of the last pack bought; none bought,
 * no low state), otherwise null.
 */
export function creditAlertState(balance: number, lastPackPoints: number | null): 'zero' | 'low' | null {
  if (balance <= 0) return 'zero';
  if (lastPackPoints && balance * 5 < lastPackPoints) return 'low';
  return null;
}
export const ALERT_RANK = { low: 1, zero: 2 } as const;

/** Who wrote a ledger row, as the organization sees it: an operator, a member, or the system (Stripe, usage debits). */
export function ledgerActor(actor: string): 'operator' | 'user' | 'system' {
  if (actor.startsWith('operator:')) return 'operator';
  if (actor.startsWith('user:')) return 'user';
  return 'system';
}

/**
 * The purchase status a Checkout session that is not paid leads to: an expired session closes it; a completed one still unpaid (a bank
 * debit under way) is open; otherwise it keeps `current`.
 */
export function unpaidSessionStatus<S extends string>(s: { status?: string; payment_status?: string }, current: S): S | 'expired' | 'open' {
  if (s.status === 'expired') return 'expired';
  if (s.status === 'complete' && s.payment_status === 'unpaid') return 'open';
  return current;
}
