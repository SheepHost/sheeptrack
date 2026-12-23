import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { VariantRevenue } from '../analytics/sql/revenue.js';
import { MIN_BUYERS, analyzeRevenue, betaInc, minSampleSizeRevenue, tCritical, tTwoSided, welch } from './revenue-stats.js';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} is not close to ${b}`);
/** An arm from the amount each person spent. */
const arm = (variant: string, spent: number[]): VariantRevenue => {
  const n = spent.length, sum = spent.reduce((a, b) => a + b, 0), mean = n ? sum / n : 0;
  return { variant, exposed: n, buyers: spent.filter((x) => x > 0).length, revenue: sum, mean, variance: n > 1 ? spent.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0 };
};
const many = (n: number, v: number) => new Array<number>(n).fill(v);
const CONTROL = arm('control', [...many(20, 10), ...many(20, 20), ...many(160, 0)]);
const TEST = arm('test', [...many(30, 20), ...many(20, 30), ...many(150, 0)]);

test('Student law: reference values (scipy.stats.t, scipy.special.betainc)', () => {
  near(betaInc(2, 3, 0.4), 0.5248); near(betaInc(0.5, 0.5, 0.25), 1 / 3); near(betaInc(50, 0.5, 0.97), 0.08169933372182264);
  assert.equal(betaInc(2, 3, 0), 0); assert.equal(betaInc(2, 3, 1), 1);
  near(tTwoSided(2, 10), 0.07338803477074037); near(tTwoSided(-2.5, 3.7), 0.07182202291182678); near(tTwoSided(1.96, 1e5), 0.04999856319430168);
  near(tTwoSided(0, 5), 1); assert.equal(tTwoSided(Infinity, 5), 0);
  near(tCritical(0.05, 10), 2.228138851986274); near(tCritical(0.025, 28.4), 2.366568542689359);
});

test("Welch's test: same t, degrees of freedom, p-value and interval as scipy.stats.ttest_ind(equal_var=False)", () => {
  const r = welch(CONTROL, TEST);
  near(CONTROL.mean, 3); near(TEST.mean, 6); near(CONTROL.variance, 41.20603015075377);
  near(r.t, 3.39924090197759); near(r.df, 325.7460652721946); near(r.pValue, 0.0007596737294285156);
  near(r.ci[0], 1.26378303866967); near(r.ci[1], 4.73621696133033);
  near(r.relativeLift!, 1); near(r.relativeCi![0], 1.26378303866967 / 3);
  assert.equal(r.reliable, true); assert.equal(r.significant, true);
  near(minSampleSizeRevenue(CONTROL.mean, CONTROL.variance, 0.1)!, 7188);
});

test('a comparison needs enough buyers: just below the minimum nothing is claimed, at the minimum it is', () => {
  const enough = (n: number) => welch(arm('control', [...many(n, 10), ...many(1000, 0)]), arm('test', [...many(200, 30), ...many(800, 0)]));
  assert.ok(enough(MIN_BUYERS - 1).pValue < 0.001);
  assert.equal(enough(MIN_BUYERS - 1).significant, false);
  assert.equal(enough(MIN_BUYERS).significant, true);
});

test('degenerate arms give no verdict and no NaN: nobody, one person, nobody bought, refunds only', () => {
  for (const [c, v] of [[arm('control', []), TEST], [arm('control', [50]), TEST], [arm('control', many(100, 0)), arm('test', many(100, 0))], [arm('control', []), arm('test', [])]] as const) {
    const r = welch(c, v);
    assert.equal(r.significant, false); assert.equal(r.pValue, 1);
    for (const x of [r.diff, r.t, r.df, ...r.ci]) assert.ok(Number.isFinite(x), JSON.stringify(r));
  }
  const refunds = welch(arm('control', [...many(40, -5), ...many(100, 0)]), TEST);
  assert.equal(refunds.relativeLift, null, 'no percentage of a negative average');
  assert.equal(minSampleSizeRevenue(0, 10, 0.1), null); assert.equal(minSampleSizeRevenue(-3, 10, 0.1), null); assert.equal(minSampleSizeRevenue(3, 0, 0.1), null);
});

test('analysis: the leader is the best significant variant, or the control when it beats every other', () => {
  const o = { currency: 'EUR', control: 'control' };
  const r = analyzeRevenue([TEST, CONTROL], { ...o, weights: [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }] });
  assert.equal(r.leader, 'test'); assert.equal(r.reliable, true); assert.equal(r.sampleRatio!.mismatch, false);
  assert.equal(r.variants[0].comparison, null); near(r.variants[1].perUser, 6); assert.equal(r.sampleSizeReached, false);
  assert.equal(analyzeRevenue([{ ...CONTROL, variant: 'test' }, { ...TEST, variant: 'control' }], o).leader, 'control');
  assert.equal(analyzeRevenue([CONTROL, { ...CONTROL, variant: 'test' }], o).leader, null, 'no difference, no leader');
  // A variant nobody saw takes no part: the level stays 5 % and the others are still judged. With three, it is halved.
  const idle = analyzeRevenue([CONTROL, TEST, arm('zero', [])], o);
  assert.equal(idle.alphaPerComparison, 0.05); assert.equal(idle.leader, 'test');
  assert.equal(analyzeRevenue([CONTROL, TEST, { ...TEST, variant: 'z' }], o).alphaPerComparison, 0.025);
  const empty = analyzeRevenue([arm('control', []), arm('test', [])], o);
  assert.equal(empty.leader, null); assert.equal(empty.reliable, false); assert.equal(empty.minSampleSizePerVariant, null);
});
