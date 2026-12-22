// "Is my traffic enough?": sample per variant (minSampleSize, at the level the results will use) and days at the current traffic.
import { effectiveWeights, minSampleSize } from './stats.js';

export type EstimateProblem = 'no_split' | 'zero_rollout' | 'no_history' | 'too_high' | 'no_traffic';
export interface SizeEstimate {
  /** Sample needed in each variant; null when it cannot be computed (see `problem`). */
  perVariant: number | null;
  /** Days until the smallest variant has it; null without a sample or without traffic. */
  daysNeeded: number | null;
  /** People expected to enter the experiment per day. */
  perDay: number;
  problem: EstimateProblem | null;
}

export interface EstimateInput {
  /** Share of people doing the goal today (0..1), null when nobody did. */
  baseline: number | null;
  mde: number;
  alpha: number;
  variants: { key: string; weight: number }[];
  /** Share of the visitors the flag lets in (0..1). */
  share: number;
  /** Distinct people seen over `days` days. */
  people: number;
  days: number;
}

export function estimateSize(i: EstimateInput): SizeEstimate {
  const perDay = i.days > 0 ? (i.people / i.days) * i.share : 0;
  const weights = Object.values(effectiveWeights(i.variants)).filter((w) => w > 0);
  const none = (problem: EstimateProblem): SizeEstimate => ({ perVariant: null, daysNeeded: null, perDay, problem });
  if (weights.length < 2) return none('no_split');
  if (i.share <= 0) return none('zero_rollout');
  if (i.baseline === null || i.baseline <= 0) return none('no_history');
  // Same correction as analyze(): each variant is compared with the control at alpha / (variants - 1).
  const perVariant = minSampleSize(i.baseline, i.mde, i.alpha / (weights.length - 1));
  if (perVariant === null) return none('too_high');
  if (perDay <= 0) return { perVariant, daysNeeded: null, perDay, problem: 'no_traffic' };
  return { perVariant, daysNeeded: Math.max(1, Math.ceil(perVariant / (perDay * Math.min(...weights)))), perDay, problem: null };
}

/** The share of visitors a flag lets into one of its variants, and whether rules keep some people out (then it is an upper bound). */
export function flagShare(flag: { rolloutPercent: number; filters: unknown }): { share: number; targeted: boolean } {
  const groups = Array.isArray(flag.filters) ? (flag.filters as { conditions?: unknown[]; rollout_percent?: number }[]) : [];
  const targeted = groups.some((g) => !!g.conditions?.length);
  // Without conditions the first group takes everyone; with them, the most generous group.
  const percents = (targeted ? groups : groups.slice(0, 1)).map((g) => g.rollout_percent ?? flag.rolloutPercent);
  return { share: (percents.length ? Math.max(...percents) : flag.rolloutPercent) / 100, targeted };
}
