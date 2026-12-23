import { describe, expect, it } from 'vitest';
import type { ExperimentAnalysis, FlagRow } from '../../core/api-product';
import { buildExperiment, clipLabel, copyKey, experimentCopy, daysLeft, emptyExpForm, estimateRequest, forest, parseBaseline, rateBars, remaining, sampleProgress, sharedComparisons, thinVariants } from './exp.model';

const cmp = (diff: number, lo: number, hi: number, significant: boolean) => ({ rateControl: 0.1, rateTest: 0.1 + diff, diff, relativeLift: diff * 10, z: 0, pValue: 0.5, ci: [lo, hi] as [number, number], relativeCi: null, significant });
const a: ExperimentAnalysis = {
  control: 'control', alpha: 0.05, chiSquare: { chi2: 0, df: 1, pValue: 1 }, minSampleSizePerVariant: 1000, mde: 0.1, sampleSizeReached: false, significant: true, leader: 'b',
  variants: [
    { variant: 'control', exposed: 400, converted: 40, rate: 0.1, frequentist: null, bayesian: { probBest: 0.1 } },
    { variant: 'b', exposed: 500, converted: 80, rate: 0.16, frequentist: cmp(0.06, 0.01, 0.11, true), bayesian: { probBest: 0.9 } },
  ],
};

describe('experiments model', () => {
  it('validates the creation form', () => {
    expect(buildExperiment(emptyExpForm()).errors).toMatchObject({ name: 'required', flagId: 'required', event: 'required' });
    const ok = buildExperiment({ ...emptyExpForm(), name: ' X ', flagId: 'f', kind: 'funnel', steps: 'view\n\ncart\npay', mde: '5' });
    expect(ok.body).toEqual({ name: 'X', flagId: 'f', goal: { kind: 'funnel', steps: [{ event: 'view' }, { event: 'cart' }, { event: 'pay' }] }, durationDays: 14, mde: 0.05 });
    expect(buildExperiment({ ...emptyExpForm(), name: 'x', flagId: 'f', event: 'buy', mde: '2,5' }).body?.mde).toBe(0.025); // decimal comma
    expect(buildExperiment({ ...emptyExpForm(), name: 'x', flagId: 'f', kind: 'funnel', steps: 'one' }).errors['steps']).toBe('steps');
  });
  it('asks for an estimate only once the flag and the goal are complete', () => {
    const f = { ...emptyExpForm(), flagId: 'f', event: ' buy ' };
    expect(estimateRequest(f)).toEqual({ flagId: 'f', goal: { kind: 'event', event: 'buy' }, mde: 0.1 });
    expect(estimateRequest({ ...f, flagId: '' })).toBeNull();
    expect(estimateRequest({ ...f, event: ' ' })).toBeNull();
    expect(estimateRequest({ ...f, kind: 'funnel', steps: 'view' })).toBeNull();
    expect(estimateRequest({ ...f, mde: '0' })).toBeNull();
    expect(estimateRequest({ ...f, mde: 'abc' })).toBeNull();
    expect(estimateRequest({ ...f, baseline: '2,5' })?.baseline).toBe(0.025);
    expect(estimateRequest({ ...f, baseline: '100' })?.baseline).toBeUndefined(); // not a rate: the field says so
    expect([parseBaseline(''), parseBaseline('0'), parseBaseline('100'), parseBaseline('x')]).toEqual([undefined, null, null, null]);
    expect([parseBaseline('0.001'), parseBaseline('99.999')]).toEqual([expect.closeTo(0.00001, 10), expect.closeTo(0.99999, 10)]); // both bounds the server takes
  });
  it('says how many people are missing and how long that takes', () => {
    const at = { ...a, sampleRatio: { expected: { control: 0.5, b: 0.5 }, mismatch: false } };
    const from = '2026-01-01T00:00:00Z', day = (n: number) => new Date(Date.parse(from) + n * 864e5).toISOString();
    // 900 people in 9 days, 100 a day, 50 per variant: the slower one needs 600 more, 12 days.
    expect(remaining(at, from, day(9))).toEqual({ missing: 1100, days: 12 });
    expect(remaining(at, from, day(0.5))).toEqual({ missing: 1100, days: null });
    expect(remaining({ ...at, minSampleSizePerVariant: null }, from, day(9))).toBeNull();
    expect(remaining({ ...at, minSampleSizePerVariant: 401 }, from, day(9))).toEqual({ missing: 1, days: 1 });
    expect(remaining({ ...at, minSampleSizePerVariant: 400 }, from, day(9))).toEqual({ missing: 0, days: null });
    // A variant with no weight gets nobody: it is not waited for.
    const three = { ...at, variants: [...at.variants, { ...at.variants[1], variant: 'off', exposed: 0 }], sampleRatio: { expected: { control: 0.5, b: 0.5, off: 0 }, mismatch: false } };
    expect(remaining(three, from, day(9))).toEqual({ missing: 1100, days: 12 });
  });
  it('copies an on/off flag into two versions, keeping who is left out', () => {
    const flag = { key: 'checkout', name: '', environment: 'prod' as const, rolloutPercent: 20, variants: null, payloads: { true: { color: 'red' } }, filters: [], dependsOn: null, active: false };
    const row = (p: object = {}) => ({ ...flag, ...p }) as unknown as FlagRow;
    expect(experimentCopy(row(), ['checkout'])).toEqual({
      key: 'checkout-ab', environment: 'prod', name: 'checkout (A/B)', active: true, rolloutPercent: 100, filters: [],
      variants: [{ key: 'control', weight: 80 }, { key: 'variant', weight: 20 }], payloads: { variant: { color: 'red' } },
    });
    for (const rolloutPercent of [0, 100]) expect(experimentCopy(row({ rolloutPercent }), []).variants!.map((v) => v.weight)).toEqual([50, 50]);
    expect(experimentCopy(row({ rolloutPercent: 33.3 }), []).variants!.map((v) => v.weight)).toEqual([66.7, 33.3]);
    expect(experimentCopy(row(), ['checkout-ab', 'checkout-ab2']).key).toBe('checkout-ab3');
    expect(copyKey('k'.repeat(100), 99)).toHaveLength(100);
    // One version only: it keeps its name and payload; one called "control" cannot be both.
    expect(experimentCopy(row({ variants: [{ key: 'new', weight: 100 }], payloads: { new: 1 } }), []).payloads).toEqual({ new: 1 });
    expect(experimentCopy(row({ variants: [{ key: 'control', weight: 100 }] }), []).variants![1].key).toBe('variant');
    const conditions = [{ property: 'plan', operator: 'eq', value: 'pro' }];
    const groups = (rolloutPercent: number, ...g: object[]) => experimentCopy(row({ rolloutPercent, filters: g }), []).filters;
    expect(groups(30, { conditions, rollout_percent: 100 }, { conditions: [], rollout_percent: 0 })).toEqual([{ conditions }, { conditions: [], rollout_percent: 0 }]);
    // Flag at 0 % with a group forced on: the other groups were not reached and stay out.
    expect(groups(0, { conditions, rollout_percent: 100 }, { conditions: [] })).toEqual([{ conditions }, { conditions: [], rollout_percent: 0 }]);
    // Flag at 0 % not released at all yet: the targeted people are the public of the test.
    expect(groups(0, { conditions })).toEqual([{ conditions }]);
  });
  it('a revenue goal carries its currency, and cannot be created without one', () => {
    const f = { ...emptyExpForm(), name: 'x', flagId: 'f', kind: 'revenue' as const };
    expect(buildExperiment(f).errors).toEqual({ currency: 'currency' });
    expect(buildExperiment({ ...f, currency: 'EUR', event: 'ignored' }).body?.goal).toEqual({ kind: 'revenue', currency: 'EUR' });
  });
  it('scales the forest plot around zero', () => {
    const f = forest(a);
    expect(f.zero).toBe(0);
    expect(f.rows[0]).toMatchObject({ variant: 'b', lo: expect.closeTo(1 / 11), hi: 1, significant: true });
  });
  it('scales rate bars and sample progress', () => {
    expect(rateBars(a).map((b) => b.w)).toEqual([0.1 / 0.16, 1]);
    expect(sampleProgress(a)).toBe(0.4);
    expect(sampleProgress({ ...a, variants: [] })).toBeNull(); // Math.min() of nothing is Infinity: it used to read as 100 %
    expect(rateBars({ ...a, variants: [] })).toEqual([]);
  });
  it('says when variants share the threshold, and which ones have too few conversions', () => {
    expect(sharedComparisons(a)).toBe(0); // older frozen results do not have it
    expect(sharedComparisons({ ...a, alphaPerComparison: 0.05 })).toBe(0);
    expect(sharedComparisons({ ...a, alphaPerComparison: 0.05 / 3 })).toBe(3);
    const arm = (variant: string, exposed: number, reliable?: boolean) => ({ ...a.variants[1], variant, exposed, frequentist: { ...cmp(0, 0, 0, false), reliable } });
    expect(thinVariants({ ...a, variants: [a.variants[0], arm('thin', 20, false), arm('ok', 500, true), arm('old', 500), arm('never shown', 0, false)] })).toEqual(['thin']);
  });
  it('counts days left', () => {
    const now = Date.parse('2026-01-10T00:00:00Z');
    expect(daysLeft('2026-01-01T00:00:00Z', 14, now)).toBe(5);
    expect(daysLeft('2026-01-01T00:00:00Z', 3, now)).toBe(0);
    expect(daysLeft(null, 3, now)).toBeNull();
  });
});

describe('clipLabel', () => {
  it('leaves a label that fits, cuts a longer one with an ellipsis', () => {
    expect(clipLabel('control')).toBe('control');
    expect(clipLabel('x'.repeat(12))).toBe('x'.repeat(12)); // exactly at the limit
    expect(clipLabel('x'.repeat(13))).toBe(`${'x'.repeat(11)}…`); // one above
    expect(clipLabel('v'.repeat(100))).toHaveLength(12);
    expect(clipLabel('')).toBe('');
  });
  it('never cuts inside a surrogate pair', () => {
    const s = '😀'.repeat(20);
    const out = clipLabel(s);
    expect(Array.from(out)).toHaveLength(12);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});
