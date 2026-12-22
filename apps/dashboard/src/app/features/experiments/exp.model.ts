// Pure helpers for experiments: creation payload, chart scales, duration.
import { parseDecimal } from '../../core/forms';
import type { ExperimentAnalysis, FlagVariant, NewExperiment } from '../../core/api-product';

export interface ExpForm { name: string; flagId: string; kind: 'event' | 'funnel' | 'revenue'; event: string; steps: string; /** Of a revenue goal; empty while it cannot be used. */ currency: string; hypothesis: string; durationDays: string; mde: string }
export const emptyExpForm = (): ExpForm => ({ name: '', flagId: '', kind: 'event', event: '', steps: '', currency: '', hypothesis: '', durationDays: '14', mde: '10' });

export const parseSteps = (text: string): string[] => text.split('\n').map((s) => s.trim()).filter(Boolean);

/** Validates the creation form; `mde` is typed as a percentage (10 -> 0.1). */
export function buildExperiment(f: ExpForm): { body?: NewExperiment; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!f.name.trim()) errors['name'] = 'required';
  if (!f.flagId) errors['flagId'] = 'required';
  const goal: NewExperiment['goal'] = { kind: f.kind };
  if (f.kind === 'event') {
    if (!f.event.trim()) errors['event'] = 'required'; else goal.event = f.event.trim();
  } else if (f.kind === 'revenue') {
    if (!f.currency) errors['currency'] = 'currency'; else goal.currency = f.currency;
  } else {
    const steps = parseSteps(f.steps);
    if (steps.length < 2 || steps.length > 10) errors['steps'] = 'steps'; else goal.steps = steps.map((event) => ({ event }));
  }
  const days = f.durationDays.trim() === '' ? undefined : Number(f.durationDays);
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365)) errors['durationDays'] = 'days';
  const mde = f.mde.trim() === '' ? undefined : parseDecimal(f.mde) / 100;
  if (mde !== undefined && !(mde >= 0.001 && mde <= 10)) errors['mde'] = 'mde';
  if (Object.keys(errors).length) return { errors };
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
