// Statistics of a revenue goal: a continuous value per exposed person, so Welch's t-test (unequal variances) instead of the test on
// proportions of stats.ts. Pure functions, tested against reference values in revenue-stats.test.ts.
import type { VariantRevenue } from '../analytics/sql/revenue.js';
import { lgamma, normInv, sampleRatio, type SampleRatio } from './stats.js';

/** Regularized incomplete beta I_x(a, b), by its continued fraction (Lentz). */
export function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // The fraction converges fast below this point only; above it, the symmetry I_x(a,b) = 1 - I_{1-x}(b,a) applies.
  if (x > (a + 1) / (a + b + 2)) return 1 - betaInc(b, a, 1 - x);
  const keep = (v: number) => (Math.abs(v) < 1e-300 ? 1e-300 : v);
  let c = 1, d = 1 / keep(1 - ((a + b) * x) / (a + 1)), h = d;
  for (let m = 1; m <= 10_000; m++) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 / keep(1 + even * d); c = keep(1 + even / c); h *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / keep(1 + odd * d); c = keep(1 + odd / c);
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 1e-14) break;
  }
  return (Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x)) * h) / a;
}

/** P(|T| > |t|) for a Student law with `df` degrees of freedom. */
export const tTwoSided = (t: number, df: number): number => (Number.isFinite(t) ? betaInc(df / 2, 0.5, df / (df + t * t)) : 0);

/** The value a Student variable exceeds in absolute value with probability `alpha` (bisection: tTwoSided decreases with t). */
export function tCritical(alpha: number, df: number): number {
  let lo = 0, hi = 2;
  while (tTwoSided(hi, df) > alpha && hi < 1e9) hi *= 2;
  for (let i = 0; i < 100; i++) { const mid = (lo + hi) / 2; if (tTwoSided(mid, df) > alpha) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export interface RevenueComparison {
  /** Revenue per exposed person: variant minus control. */
  diff: number;
  relativeLift: number | null;
  t: number; df: number; pValue: number;
  /** Interval of `diff` at the level of the comparison (1 - alpha). */
  ci: [number, number];
  relativeCi: [number, number] | null;
  /** False with fewer than MIN_BUYERS buyers on either side: a handful of orders decides the average, `significant` then stays false. */
  reliable: boolean;
  significant: boolean;
}

/** Buyers each variant needs before its average is trusted: most people spend nothing and a few spend a lot, so the number of purchases is what counts. */
export const MIN_BUYERS = 30;

/** Welch's t-test on the revenue per exposed person, people without a purchase counting as zero. */
export function welch(control: VariantRevenue, test: VariantRevenue, alpha = 0.05): RevenueComparison {
  const diff = test.mean - control.mean;
  // No spread at all (nobody bought) or a single person on a side: nothing to test.
  const testable = control.exposed > 1 && test.exposed > 1 && control.variance + test.variance > 0;
  const v1 = testable ? control.variance / control.exposed : 0, v2 = testable ? test.variance / test.exposed : 0;
  const se = Math.sqrt(v1 + v2);
  const df = testable ? (v1 + v2) ** 2 / (v1 ** 2 / (control.exposed - 1) + v2 ** 2 / (test.exposed - 1)) : 0;
  const t = testable ? diff / se : 0;
  const pValue = testable ? tTwoSided(t, df) : 1;
  const half = testable ? tCritical(alpha, df) * se : 0;
  const ci: [number, number] = [diff - half, diff + half];
  const reliable = testable && control.buyers >= MIN_BUYERS && test.buyers >= MIN_BUYERS;
  const base = control.mean > 0 ? control.mean : null; // refunds can bring the control to zero or below: a percentage of it means nothing
  return {
    diff, relativeLift: base ? diff / base : null, t, df, pValue, ci, relativeCi: base ? [ci[0] / base, ci[1] / base] : null,
    reliable, significant: reliable && pValue < alpha,
  };
}

/** People needed per variant to detect a relative change `mde` of the control's revenue per person (two-sided, both sides as spread as the control). */
export function minSampleSizeRevenue(mean: number, variance: number, mde: number, alpha = 0.05, power = 0.8): number | null {
  if (mean <= 0 || variance <= 0 || mde === 0) return null;
  return Math.ceil(((normInv(1 - alpha / 2) + normInv(power)) ** 2 * 2 * variance) / (mean * mde) ** 2);
}

export interface RevenueVariantResult { variant: string; exposed: number; buyers: number; revenue: number; perUser: number; stdDev: number; comparison: RevenueComparison | null }
export interface RevenueAnalysis {
  currency: string;
  control: string;
  alpha: number;
  /** Level of each comparison with the control: alpha / (exposed variants - 1), at least 1 (Bonferroni), as for conversion goals. */
  alphaPerComparison: number;
  variants: RevenueVariantResult[];
  mde: number;
  minSampleSizePerVariant: number | null;
  sampleSizeReached: boolean;
  minBuyersPerVariant: number;
  significant: boolean;
  /** The control and at least one other variant were exposed, and each exposed variant has enough buyers. */
  reliable: boolean;
  sampleRatio: SampleRatio | null;
  /** The variant that earns the most, when the test says so: the best of those significantly above the control, or the control when it beats every other. */
  leader: string | null;
  otherCurrencies: { currency: string | null; purchases: number }[];
}

export function analyzeRevenue(
  arms: VariantRevenue[],
  o: { currency: string; control: string; alpha?: number; mde?: number; weights?: { key: string; weight: number }[]; otherCurrencies?: RevenueAnalysis['otherCurrencies'] },
): RevenueAnalysis {
  const alpha = o.alpha ?? 0.05, mde = o.mde ?? 0.1;
  const sorted = [...arms].sort((a, b) => a.variant.localeCompare(b.variant));
  const control = sorted.find((a) => a.variant === o.control) ?? sorted[0];
  const live = sorted.filter((a) => a.exposed > 0);
  const alphaAdj = alpha / Math.max(1, live.length - 1);
  const variants = sorted.map((a): RevenueVariantResult => ({
    variant: a.variant, exposed: a.exposed, buyers: a.buyers, revenue: a.revenue, perUser: a.mean, stdDev: Math.sqrt(a.variance),
    comparison: a === control ? null : welch(control, a, alphaAdj),
  }));
  const others = variants.filter((v) => v.comparison && v.exposed > 0);
  const reliable = control.exposed > 0 && others.length > 0 && others.every((v) => v.comparison!.reliable);
  const n = control.exposed > 0 ? minSampleSizeRevenue(control.mean, control.variance, mde, alphaAdj) : null;
  const best = others.reduce<RevenueVariantResult | undefined>((m, v) => (v.comparison!.significant && v.comparison!.diff > 0 && (!m || v.perUser > m.perUser) ? v : m), undefined);
  const controlWins = others.length > 0 && others.every((v) => v.comparison!.significant && v.comparison!.diff < 0);
  return {
    currency: o.currency, control: control.variant, alpha, alphaPerComparison: alphaAdj, variants, mde,
    minSampleSizePerVariant: n, sampleSizeReached: n !== null && live.length >= 2 && live.every((a) => a.exposed >= n), minBuyersPerVariant: MIN_BUYERS,
    significant: others.some((v) => v.comparison!.significant), reliable,
    sampleRatio: o.weights?.length ? sampleRatio(arms.map((a) => ({ variant: a.variant, exposed: a.exposed, converted: a.buyers })), o.weights) : null,
    leader: !reliable ? null : best ? best.variant : controlWins ? control.variant : null,
    otherCurrencies: o.otherCurrencies ?? [],
  };
}
