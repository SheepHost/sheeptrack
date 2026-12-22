// Experiment statistics (FR-FLG-10/12): frequentist two-proportion z-test + chi-square, Bayesian Beta-Binomial.
// Pure functions, no dependency: tested against reference values in stats.test.ts.

export interface Arm { variant: string; exposed: number; converted: number }

// ---------- special functions ----------
export function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941678, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, t = x + 5.5;
  t -= (x + 0.5) * Math.log(t);
  let s = 1.000000000190015;
  for (const k of c) s += k / ++y;
  return -t + Math.log((2.5066282746310007 * s) / x);
}

/** Regularized upper incomplete gamma Q(a, x). */
export function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) { // series for P
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 500; n++) { del *= x / ++ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d; // continued fraction for Q
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}

/** Standard normal CDF. */
export function normCdf(z: number): number {
  const p = 0.5 * (1 - gammaQ(0.5, (z * z) / 2)); // P(|N| < z) / 2... = erf-based half mass
  return z >= 0 ? 0.5 + p : 0.5 - p;
}

/** Standard normal quantile (Acklam, relative error 1e-9). */
export function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// ---------- frequentist ----------
export interface Comparison {
  rateControl: number; rateTest: number;
  diff: number; relativeLift: number | null;
  z: number; pValue: number;
  /** (1 - alpha) interval of the absolute difference (unpooled standard error), alpha being the level this comparison was run at:
   *  analyze() passes the Bonferroni-adjusted level, so with several compared variants it is wider than 95 % (97.5 % for 2 of them). */
  ci: [number, number];
  /** Same interval relative to the control rate. */
  relativeCi: [number, number] | null;
  /** False when the normal approximation does not hold (an expected count under 5, or an arm with no exposure): the p-value is then not trusted and `significant` stays false. */
  reliable: boolean;
  significant: boolean;
}

/** Two-sided two-proportion z-test (pooled variance for the test, unpooled for the interval), at level `alpha` (interval: 1 - alpha). */
export function twoProportion(control: Arm, test: Arm, alpha = 0.05): Comparison {
  const n1 = control.exposed, n2 = test.exposed;
  const p1 = n1 ? control.converted / n1 : 0, p2 = n2 ? test.converted / n2 : 0;
  const pooled = n1 + n2 ? (control.converted + test.converted) / (n1 + n2) : 0;
  const se0 = Math.sqrt(pooled * (1 - pooled) * (1 / (n1 || Infinity) + 1 / (n2 || Infinity)));
  const z = se0 ? (p2 - p1) / se0 : 0;
  const pValue = se0 ? 2 * (1 - normCdf(Math.abs(z))) : 1;
  const se = Math.sqrt((p1 * (1 - p1)) / (n1 || Infinity) + (p2 * (1 - p2)) / (n2 || Infinity));
  const k = normInv(1 - alpha / 2);
  const diff = p2 - p1;
  // z-test validity (rule of thumb): every cell of the 2x2 table expects at least 5. 0/10 vs 4/10 gives p = 0.025 but Fisher's exact test says ~0.09.
  const reliable = n1 > 0 && n2 > 0 && [n1, n2].every((n) => n * pooled >= 5 && n * (1 - pooled) >= 5);
  const ci: [number, number] = [diff - k * se, diff + k * se];
  return {
    rateControl: p1, rateTest: p2, diff, relativeLift: p1 ? diff / p1 : null, z, pValue, ci,
    relativeCi: p1 ? [ci[0] / p1, ci[1] / p1] : null, reliable, significant: reliable && pValue < alpha,
  };
}

/** Pearson chi-square test of independence on the variants x (converted, not converted) table. */
export function chiSquare(arms: Arm[]): { chi2: number; df: number; pValue: number } {
  const N = arms.reduce((a, x) => a + x.exposed, 0), C = arms.reduce((a, x) => a + x.converted, 0);
  let chi2 = 0;
  for (const x of arms) {
    for (const [obs, tot] of [[x.converted, C], [x.exposed - x.converted, N - C]] as const) {
      const exp = (x.exposed * tot) / N;
      if (exp > 0) chi2 += (obs - exp) ** 2 / exp;
    }
  }
  const df = arms.length - 1;
  return { chi2, df, pValue: df > 0 && N > 0 ? gammaQ(df / 2, chi2 / 2) : 1 };
}

export interface SampleRatio {
  /** Share of the exposures each variant should get (0..1), from the flag weights as the evaluator applies them. */
  expected: Record<string, number>;
  chi2: number;
  df: number;
  pValue: number;
  /** The exposures do not follow the configured weights (p < 0.001): the assignment or the exposure tracking is broken, results cannot be trusted. */
  mismatch: boolean;
}
/** SRM is a strict test: at 0.001 a healthy experiment is flagged once in a thousand, a broken split almost always. */
export const SRM_ALPHA = 0.001;

/**
 * Share of users each variant gets, following evaluateFlag: weights are cumulative over the variant order, the cumulative sum is capped at
 * 100 and the last variant takes whatever is left up to 100.
 */
export function effectiveWeights(variants: { key: string; weight: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  let acc = 0;
  variants.forEach((v, i) => {
    const from = Math.min(acc, 100);
    acc += Math.max(0, v.weight);
    const to = i === variants.length - 1 ? 100 : Math.min(acc, 100);
    out[v.key] = (out[v.key] ?? 0) + Math.max(0, to - from) / 100;
  });
  return out;
}

/** Chi-square goodness of fit of the exposures per variant against the configured split (sample ratio mismatch). Null when there is nothing to test. */
export function sampleRatio(arms: Arm[], variants: { key: string; weight: number }[]): SampleRatio | null {
  const expected = effectiveWeights(variants);
  const N = arms.reduce((a, x) => a + x.exposed, 0);
  if (N === 0) return null;
  // Exposures in a variant that should get none: no test needed.
  const stray = arms.some((a) => a.exposed > 0 && !((expected[a.variant] ?? 0) > 0));
  const tested = arms.filter((a) => (expected[a.variant] ?? 0) > 0);
  const df = tested.length - 1;
  if (!stray && df < 1) return null;
  let chi2 = 0;
  for (const a of tested) {
    const exp = N * expected[a.variant];
    chi2 += (a.exposed - exp) ** 2 / exp;
  }
  const pValue = stray ? 0 : gammaQ(df / 2, chi2 / 2);
  return { expected, chi2, df: Math.max(df, 0), pValue, mismatch: pValue < SRM_ALPHA };
}

/** Users needed per variant to detect a relative lift `mde` over `baseline` (two-sided, normal approximation). */
export function minSampleSize(baseline: number, mde: number, alpha = 0.05, power = 0.8): number | null {
  const p2 = baseline * (1 + mde);
  if (baseline <= 0 || p2 >= 1 || mde === 0) return null;
  const za = normInv(1 - alpha / 2), zb = normInv(power);
  return Math.ceil(((za + zb) ** 2 * (baseline * (1 - baseline) + p2 * (1 - p2))) / (p2 - baseline) ** 2);
}

// ---------- Bayesian ----------
/** mulberry32: small seeded PRNG so results are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(u: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}
/** Marsaglia-Tsang gamma sampler (shape >= 1 here: Beta(1 + s, 1 + f)). */
function gammaSample(shape: number, u: () => number): number {
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = gaussian(u); v = 1 + c * x; } while (v <= 0);
    v = v ** 3;
    const r = u();
    if (r < 1 - 0.0331 * x ** 4 || Math.log(r) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
export const betaSample = (a: number, b: number, u: () => number) => { const x = gammaSample(a, u); return x / (x + gammaSample(b, u)); };

export interface Bayes {
  /** P(variant has the highest true conversion rate). */
  probBest: number;
  /** P(variant beats the control). */
  probBeatControl: number | null;
  /** Expected conversion rate lost if this variant is shipped and another one is better. */
  expectedLoss: number;
  credible95: [number, number];
  /** Posterior mean of the rate, Beta(1,1) prior. */
  mean: number;
}

/** Beta-Binomial model with uniform priors, Monte-Carlo with a fixed seed. `controlIdx` < 0: no control to compare with (probBeatControl is null). */
export function bayesian(arms: Arm[], controlIdx = 0, seed = 1, draws = 20000): Bayes[] {
  const u = rng(seed);
  const samples = arms.map(() => new Float64Array(draws));
  for (let i = 0; i < draws; i++) arms.forEach((a, k) => { samples[k][i] = betaSample(1 + a.converted, 1 + a.exposed - a.converted, u); });
  const best = new Array(arms.length).fill(0), beat = new Array(arms.length).fill(0), loss = new Array(arms.length).fill(0);
  for (let i = 0; i < draws; i++) {
    let mx = -1, arg = 0;
    arms.forEach((_, k) => { if (samples[k][i] > mx) { mx = samples[k][i]; arg = k; } });
    best[arg]++;
    arms.forEach((_, k) => { loss[k] += mx - samples[k][i]; if (controlIdx >= 0 && samples[k][i] > samples[controlIdx][i]) beat[k]++; });
  }
  return arms.map((a, k) => {
    const sorted = Float64Array.from(samples[k]).sort();
    return {
      probBest: best[k] / draws, probBeatControl: controlIdx < 0 || k === controlIdx ? null : beat[k] / draws, expectedLoss: loss[k] / draws,
      credible95: [sorted[Math.floor(0.025 * draws)], sorted[Math.floor(0.975 * draws)]] as [number, number],
      mean: (1 + a.converted) / (2 + a.exposed),
    };
  });
}

// ---------- combined report ----------
export interface VariantResult extends Arm { rate: number; frequentist: Comparison | null; bayesian: Bayes }
export interface ExperimentAnalysis {
  control: string;
  /** The level asked for (default 5 %), before the correction for several variants. */
  alpha: number;
  /** The level each variant-vs-control test and its interval really use: alpha / (exposed variants - 1), at least 1 (Bonferroni). */
  alphaPerComparison: number;
  variants: VariantResult[];
  /** Over the variants that have exposures: a variant nobody was exposed to is not part of the test. */
  chiSquare: { chi2: number; df: number; pValue: number };
  /** Per variant, to detect `mde` (relative) over the control rate with 80 % power, at `alphaPerComparison`. */
  minSampleSizePerVariant: number | null;
  mde: number;
  /** Every exposed variant has at least minSampleSizePerVariant exposures (and there are two of them to compare). */
  sampleSizeReached: boolean;
  /** At least one variant differs significantly from the control. */
  significant: boolean;
  /**
   * The comparisons can be trusted: the control and at least one other variant have exposures, and every exposed variant is compared on
   * enough conversions for the normal approximation (Comparison.reliable). Variants with no exposure are ignored. When false, `leader`
   * is null whatever the rates say: it is what "Stop & ship" must wait for.
   */
  reliable: boolean;
  /** Exposures against the configured split; null when the flag weights are not known or nobody was exposed. */
  sampleRatio: SampleRatio | null;
  /** Variant with the best rate among the significant (or Bayesian P(best) > 95 %); null while undecided or not `reliable`. */
  leader: string | null;
}

/** What an arm with no exposure gets: the prior alone, no claim of being best. */
const UNEXPOSED_BAYES: Bayes = { probBest: 0, probBeatControl: null, expectedLoss: 0, credible95: [0, 1], mean: 0.5 };

export function analyze(arms: Arm[], o: { control?: string; alpha?: number; mde?: number; seed?: number; weights?: { key: string; weight: number }[] } = {}): ExperimentAnalysis {
  const alpha = o.alpha ?? 0.05, mde = o.mde ?? 0.1;
  const sorted = [...arms].sort((a, b) => a.variant.localeCompare(b.variant));
  const ci = Math.max(0, sorted.findIndex((a) => a.variant === (o.control ?? 'control')));
  // A variant nobody was exposed to (weight 0, a variant added late) takes no part: it is no comparison to correct for, no sample to wait
  // for, no reason to distrust the others, and no rival in the Bayesian "best".
  const live = sorted.map((_, k) => k).filter((k) => sorted[k].exposed > 0);
  const controlLive = live.includes(ci);
  // Bonferroni: the exposed variants other than the control are each compared to it, so each test gets alpha / that count to keep the family-wise error at alpha.
  const alphaAdj = alpha / Math.max(1, live.length - 1);
  const liveArms = live.map((k) => sorted[k]);
  const bayLive = liveArms.length ? bayesian(liveArms, controlLive ? live.indexOf(ci) : -1, o.seed ?? 1) : [];
  const variants: VariantResult[] = sorted.map((a, k) => ({
    ...a, rate: a.exposed ? a.converted / a.exposed : 0,
    frequentist: k === ci ? null : twoProportion(sorted[ci], a, alphaAdj), bayesian: live.includes(k) ? bayLive[live.indexOf(k)] : UNEXPOSED_BAYES,
  }));
  const n = sorted[ci] && controlLive ? minSampleSize(variants[ci].rate, mde, alphaAdj) : null;
  const sig = variants.some((v) => v.frequentist?.significant);
  // No winner (frequentist or Bayesian) while a comparison rests on too few conversions: that is what "Stop & ship" acts on.
  const reliable = controlLive && live.length >= 2 && live.every((k) => k === ci || variants[k].frequentist!.reliable);
  const best = live.length ? variants[live.reduce((m, k) => (variants[k].rate > variants[m].rate ? k : m), live[0])] : undefined;
  return {
    control: sorted[ci]?.variant ?? '', alpha, alphaPerComparison: alphaAdj, variants, chiSquare: chiSquare(liveArms),
    minSampleSizePerVariant: n, mde, sampleSizeReached: n !== null && live.length >= 2 && liveArms.every((a) => a.exposed >= n),
    significant: sig, reliable, sampleRatio: o.weights?.length ? sampleRatio(arms, o.weights) : null,
    leader: best && reliable && (best.frequentist?.significant || best.bayesian.probBest > 0.95) ? best.variant : null,
  };
}
