// Pure helpers for experiments: creation payload, chart scales, duration.
import { parseDecimal } from '../../core/forms';
import type { ExperimentAnalysis, ExperimentEstimateRequest, FlagRow, FlagVariant, FlagWrite, NewExperiment } from '../../core/api-product';

export interface ExpForm { name: string; flagId: string; kind: 'event' | 'funnel' | 'revenue'; event: string; steps: string; /** Of a revenue goal; empty while it cannot be used. */ currency: string; hypothesis: string; durationDays: string; mde: string; /** Current rate typed by hand (%), only when the goal has no history; not saved. */ baseline: string }
export const emptyExpForm = (): ExpForm => ({ name: '', flagId: '', kind: 'event', event: '', steps: '', currency: '', hypothesis: '', durationDays: '14', mde: '10', baseline: '' });

export const parseSteps = (text: string): string[] => text.split('\n').map((s) => s.trim()).filter(Boolean);

/** Field and code of the error shown when the goal is incomplete. */
const GOAL_ERROR: Record<ExpForm['kind'], [string, string]> = { event: ['event', 'required'], funnel: ['steps', 'steps'], revenue: ['currency', 'currency'] };

/** The goal as the server takes it; null while it is incomplete. */
export function buildGoal(f: ExpForm): NewExperiment['goal'] | null {
  if (f.kind === 'event') return f.event.trim() ? { kind: f.kind, event: f.event.trim() } : null;
  if (f.kind === 'revenue') return f.currency ? { kind: f.kind, currency: f.currency } : null;
  const steps = parseSteps(f.steps);
  return steps.length >= 2 && steps.length <= 10 ? { kind: f.kind, steps: steps.map((event) => ({ event })) } : null;
}

/** The hand-typed current rate as a share; undefined when empty, null when it is not a rate. */
export function parseBaseline(text: string): number | null | undefined {
  if (!text.trim()) return undefined;
  const x = parseDecimal(text) / 100;
  return x >= 0.00001 && x <= 0.99999 ? x : null;
}

/** What to ask the server before creating: only conversion goals have a sample size. Null while the flag or the goal is missing. */
export function estimateRequest(f: ExpForm): ExperimentEstimateRequest | null {
  const goal = buildGoal(f);
  if (!f.flagId || !goal || goal.kind === 'revenue') return null;
  const mde = f.mde.trim() === '' ? undefined : parseDecimal(f.mde) / 100;
  if (mde !== undefined && !(mde >= 0.001 && mde <= 10)) return null;
  const baseline = parseBaseline(f.baseline);
  return { flagId: f.flagId, goal, ...(mde ? { mde } : {}), ...(baseline ? { baseline } : {}) };
}

export interface Remaining {
  /** People still to expose, all variants together. */
  missing: number;
  /** Days at the traffic seen so far; null before a full day of it. */
  days: number | null;
}
/** What "sample not reached yet" means: how many people are missing and about how long that takes. Null without a sample size. */
export function remaining(a: ExperimentAnalysis, from: string | null | undefined, to: string | null | undefined): Remaining | null {
  const n = a.minSampleSizePerVariant;
  if (!n) return null;
  const share = (variant: string) => a.sampleRatio?.expected[variant] ?? 1 / a.variants.length;
  // A variant with no weight gets nobody: there is nothing to wait for.
  const short = a.variants.filter((v) => share(v.variant) > 0 && v.exposed < n);
  const missing = short.reduce((sum, v) => sum + n - v.exposed, 0);
  const elapsed = from && to ? (new Date(to).getTime() - new Date(from).getTime()) / 864e5 : 0;
  const total = a.variants.reduce((sum, v) => sum + v.exposed, 0);
  const days = missing && total && elapsed >= 1 ? Math.max(...short.map((v) => Math.ceil((n - v.exposed) / ((total / elapsed) * share(v.variant))))) : null;
  return { missing, days };
}

/** Validates the creation form; `mde` is typed as a percentage (10 -> 0.1). */
export function buildExperiment(f: ExpForm): { body?: NewExperiment; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!f.name.trim()) errors['name'] = 'required';
  if (!f.flagId) errors['flagId'] = 'required';
  const goal = buildGoal(f);
  if (!goal) { const field = GOAL_ERROR[f.kind]; errors[field[0]] = field[1]; }
  const days = f.durationDays.trim() === '' ? undefined : Number(f.durationDays);
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365)) errors['durationDays'] = 'days';
  const mde = f.mde.trim() === '' ? undefined : parseDecimal(f.mde) / 100;
  if (mde !== undefined && !(mde >= 0.001 && mde <= 10)) errors['mde'] = 'mde';
  if (!goal || Object.keys(errors).length) return { errors };
  return { errors, body: { name: f.name.trim(), flagId: f.flagId, goal, ...(f.hypothesis.trim() ? { hypothesis: f.hypothesis.trim() } : {}), ...(days ? { durationDays: days } : {}), ...(mde ? { mde } : {}) } };
}

export interface ForestRow { variant: string; lo: number; mid: number; hi: number; significant: boolean }
/** Positions (0..1) of the 95 % interval of each variant's absolute difference vs control; `zero` is the no-effect line. */
export function forest(a: ExperimentAnalysis): { rows: ForestRow[]; zero: number; min: number; max: number } {
  const tests = a.variants.filter((v) => v.frequentist);
  const los = tests.map((v) => v.frequentist!.ci[0]), his = tests.map((v) => v.frequentist!.ci[1]);
  const min = Math.min(0, ...los), max = Math.max(0, ...his);
  const span = max - min || 1, at = (x: number) => (x - min) / span;
  return {
    min, max, zero: at(0),
    rows: tests.map((v) => ({ variant: v.variant, lo: at(v.frequentist!.ci[0]), mid: at(v.frequentist!.diff), hi: at(v.frequentist!.ci[1]), significant: v.frequentist!.significant })),
  };
}

/** Bar widths (0..1) for conversion rates, scaled to the best variant so small rates stay readable. */
export function rateBars(a: ExperimentAnalysis): { variant: string; rate: number; w: number }[] {
  const max = Math.max(...a.variants.map((v) => v.rate), 0);
  return a.variants.map((v) => ({ variant: v.variant, rate: v.rate, w: max ? v.rate / max : 0 }));
}

/** Share (0..1) of the minimum sample reached by the smallest arm. */
export const sampleProgress = (a: ExperimentAnalysis): number | null =>
  a.minSampleSizePerVariant && a.variants.length ? Math.min(1, Math.min(...a.variants.map((v) => v.exposed)) / a.minSampleSizePerVariant) : null; // no variant yet: Math.min() of nothing is Infinity, which read as 100 %

/** Number of variants that share the threshold because each is compared with the control; 0 when there is only one (nothing to explain). */
export const sharedComparisons = (a: Pick<ExperimentAnalysis, 'alpha' | 'alphaPerComparison'>): number => (a.alphaPerComparison && a.alphaPerComparison < a.alpha ? Math.round(a.alpha / a.alphaPerComparison) : 0);

/** Exposed variants with too few conversions for the test to be trusted. */
export const thinVariants = (a: ExperimentAnalysis): string[] => a.variants.filter((v) => v.exposed > 0 && v.frequentist?.reliable === false).map((v) => v.variant);

export const daysLeft = (startedAt: string | null, durationDays: number | undefined, now = Date.now()): number | null =>
  startedAt && durationDays ? Math.max(0, Math.ceil((new Date(startedAt).getTime() + durationDays * 864e5 - now) / 864e5)) : null;

export const isMultivariate = (v: FlagVariant[] | null | undefined): boolean => !!v && v.length >= 2;

/** Label that fits a chart column: cut at `max` characters (code points, never inside a surrogate pair) with an ellipsis. The full text goes in a <title>. */
export function clipLabel(s: string, max = 12): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

/** Key of the two-version copy of a flag, within the 100 characters a key may have. */
export const copyKey = (key: string, n = 1): string => {
  const suffix = `-ab${n > 1 ? n : ''}`;
  return key.slice(0, 100 - suffix.length) + suffix;
};

/**
 * A two-version copy of an on/off (or single-version) flag, to run an experiment on it. An on/off flag cannot be compared as it is:
 * "off" is recorded the same way whether the draw, the targeting or a switched-off flag said no, so it is no control group. In the copy
 * everyone targeted gets a version, and the old rollout percentage becomes the share of the new one.
 */
export function experimentCopy(f: FlagRow, taken: string[]): FlagWrite & { key: string; environment: FlagRow['environment'] } {
  let n = 1;
  while (taken.includes(copyKey(f.key, n))) n++;
  const only = f.variants?.[0]?.key;
  const variant = only && only !== 'control' ? only : 'variant';
  const share = f.rolloutPercent > 0 && f.rolloutPercent < 100 ? f.rolloutPercent : 50;
  const reaches = f.filters.some((g) => (g.rollout_percent ?? 0) > 0);
  // People a group left out stay out; its other percentages and forced version would skew the draw.
  const filters = f.filters.map((g) => {
    const out = (g.rollout_percent ?? f.rolloutPercent) === 0 && (g.rollout_percent === 0 || reaches);
    return { conditions: g.conditions, ...(out ? { rollout_percent: 0 } : {}) };
  });
  const payload = f.payloads?.[only ?? 'true'];
  return {
    key: copyKey(f.key, n), environment: f.environment, name: `${f.name || f.key} (A/B)`.slice(0, 200), active: true, rolloutPercent: 100,
    variants: [{ key: 'control', weight: Math.round((100 - share) * 100) / 100 }, { key: variant, weight: share }],
    filters, ...(payload !== undefined ? { payloads: { [variant]: payload } } : {}), ...(f.dependsOn ? { dependsOn: f.dependsOn } : {}),
  };
}
