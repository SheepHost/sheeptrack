import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, bayesian, effectiveWeights, sampleRatio, chiSquare, minSampleSize, normCdf, normInv, twoProportion } from './stats.js';

const close = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

// Reference values computed independently with Python's math.erfc (same formulas, double precision).
test('normal cdf / quantile', () => {
  close(normCdf(1.959963984540054), 0.975, 1e-12);
  close(normInv(0.975), 1.959963984540054, 1e-8);
});

test('known effect 10 % -> 12 % on 10 000 users per arm: significant, matches reference', () => {
  const c = { variant: 'control', exposed: 10000, converted: 1000 }, t = { variant: 'test', exposed: 10000, converted: 1200 };
  const r = twoProportion(c, t);
  close(r.z, 4.519846147055685, 1e-9);
  close(r.pValue, 6.188458781738767e-6, 1e-10);
  close(r.ci[0], 0.011331728284555387, 1e-7);
  close(r.ci[1], 0.028668271715444615, 1e-7);
  close(r.relativeLift!, 0.2, 1e-12);
  assert.ok(r.significant);
  const chi = chiSquare([c, t]); // 2 arms: chi2 = z^2 and the same p-value
  close(chi.chi2, r.z ** 2, 1e-9);
  close(chi.pValue, r.pValue, 1e-10);
  assert.equal(chi.df, 1);
  assert.equal(minSampleSize(0.1, 0.1), 14749);
});

test('same effect on 1 000 users per arm: not significant (reference p = 0.1529)', () => {
  const r = twoProportion({ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'test', exposed: 1000, converted: 120 });
  close(r.z, 1.4293008498232322, 1e-9);
  close(r.pValue, 0.152917781863946, 1e-9);
  assert.ok(!r.significant);
  assert.ok(r.ci[0] < 0 && r.ci[1] > 0, 'interval contains 0');
});

test('Bayesian probability of being best: seeded, close to the normal approximation', () => {
  const arms = [{ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'test', exposed: 1000, converted: 120 }];
  const b = bayesian(arms, 0, 42);
  close(b[1].probBest, 0.924, 0.02);
  close(b[0].probBest + b[1].probBest, 1, 1e-12);
  assert.deepEqual(bayesian(arms, 0, 42).map((x) => x.probBest), b.map((x) => x.probBest), 'same seed, same result');
  const big = bayesian([{ variant: 'control', exposed: 10000, converted: 1000 }, { variant: 'test', exposed: 10000, converted: 1200 }], 0, 1);
  assert.ok(big[1].probBest > 0.999);
  assert.ok(big[1].credible95[0] > 0.11 && big[1].credible95[1] < 0.13);
});

test('analyze: three variants, leader and sample size', () => {
  const a = analyze([
    { variant: 'control', exposed: 10000, converted: 1000 }, { variant: 'a', exposed: 10000, converted: 1200 }, { variant: 'b', exposed: 10000, converted: 1010 },
  ]);
  assert.equal(a.control, 'control');
  assert.equal(a.leader, 'a');
  assert.ok(a.significant && !a.sampleSizeReached);
  assert.equal(a.minSampleSizePerVariant, minSampleSize(0.1, 0.1, 0.025), 'two variants share alpha: the sample size is computed at 0.05 / 2, like the tests');
  assert.ok(a.minSampleSizePerVariant! > 14749);
  assert.ok(a.variants.find((v) => v.variant === 'b')!.frequentist!.pValue > 0.5);
});

test('twoProportion: tiny samples are never significant (normal approximation not valid)', () => {
  const small = twoProportion({ variant: 'control', exposed: 10, converted: 0 }, { variant: 'test', exposed: 10, converted: 4 });
  assert.ok(small.pValue < 0.05, 'the raw z-test would call it significant');
  assert.equal(small.reliable, false);
  assert.equal(small.significant, false);
  const rare = twoProportion({ variant: 'control', exposed: 1000, converted: 0 }, { variant: 'test', exposed: 1000, converted: 5 });
  assert.equal(rare.significant, false, '0/1000 vs 5/1000: expected conversions 2.5 < 5');
  const ok = twoProportion({ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'test', exposed: 1000, converted: 150 });
  assert.equal(ok.reliable, true);
  assert.equal(ok.significant, true);
  assert.equal(twoProportion({ variant: 'control', exposed: 0, converted: 0 }, { variant: 'test', exposed: 0, converted: 0 }).significant, false);
});

test('analyze: no leader from a tiny sample, Bonferroni applied to several variants', () => {
  const tiny = analyze([{ variant: 'control', exposed: 10, converted: 0 }, { variant: 'test', exposed: 10, converted: 4 }]);
  assert.equal(tiny.significant, false);
  assert.equal(tiny.leader, null, 'the Bayesian 98 % on 10 users per arm is not a winner either');
  const arms = [{ variant: 'control', exposed: 2000, converted: 200 }, { variant: 'a', exposed: 2000, converted: 244 }, { variant: 'b', exposed: 2000, converted: 200 }];
  const forA = (r: ReturnType<typeof analyze>) => r.variants.find((v) => v.variant === 'a')!.frequentist!;
  const two = forA(analyze(arms.slice(0, 2)));
  const three = forA(analyze(arms));
  assert.ok(two.pValue > 0.025 && two.pValue < 0.05, `p = ${two.pValue}`);
  assert.equal(two.significant, true);
  assert.equal(three.significant, false, 'same p-value, but two comparisons share alpha: 0.05 / 2');
});

test('analyze: a variant with no exposure is ignored, it does not block the leader (control 100/1000, a 150/1000, b 0/0)', () => {
  const r = analyze([{ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'a', exposed: 1000, converted: 150 }, { variant: 'b', exposed: 0, converted: 0 }]);
  assert.equal(r.significant, true);
  assert.equal(r.reliable, true);
  assert.equal(r.leader, 'a', 'was null for ever: "reliable" demanded n > 0 of the empty arm too');
  // Bonferroni counts the exposed variants only: one comparison, so the interval and the test run at the full 5 %.
  assert.equal(r.alphaPerComparison, 0.05);
  const same = analyze([{ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'a', exposed: 1000, converted: 150 }]);
  assert.deepEqual(r.variants.find((v) => v.variant === 'a')!.frequentist, same.variants.find((v) => v.variant === 'a')!.frequentist, 'the empty arm changes nothing for the others');
  assert.deepEqual(r.variants.find((v) => v.variant === 'a')!.bayesian, same.variants.find((v) => v.variant === 'a')!.bayesian, 'and it is no Bayesian rival either');
  assert.deepEqual([r.chiSquare.df, r.chiSquare.pValue], [same.chiSquare.df, same.chiSquare.pValue]);
  const empty = r.variants.find((v) => v.variant === 'b')!;
  assert.equal(empty.frequentist!.significant, false);
  assert.deepEqual([empty.bayesian.probBest, empty.bayesian.mean], [0, 0.5]);
  assert.equal(r.minSampleSizePerVariant, same.minSampleSizePerVariant);
  assert.equal(r.sampleSizeReached, same.sampleSizeReached, 'an arm nobody sees cannot hold the sample size back');
});

test('analyze: edge cases around empty arms', () => {
  const allEmpty = analyze([{ variant: 'control', exposed: 0, converted: 0 }, { variant: 'a', exposed: 0, converted: 0 }, { variant: 'b', exposed: 0, converted: 0 }]);
  assert.deepEqual([allEmpty.leader, allEmpty.significant, allEmpty.reliable, allEmpty.sampleSizeReached, allEmpty.minSampleSizePerVariant], [null, false, false, false, null]);
  assert.equal(allEmpty.alphaPerComparison, 0.05, 'the divisor is at least 1');
  assert.ok(allEmpty.variants.every((v) => v.bayesian.probBest === 0));
  assert.equal(allEmpty.chiSquare.pValue, 1);

  // A single exposed arm: nothing to compare, however good its Bayesian posterior looks alone (P(best) would be 1).
  const lone = analyze([{ variant: 'control', exposed: 5000, converted: 2500 }, { variant: 'a', exposed: 0, converted: 0 }]);
  assert.deepEqual([lone.leader, lone.reliable, lone.significant, lone.sampleSizeReached], [null, false, false, false]);
  const loneTest = analyze([{ variant: 'control', exposed: 0, converted: 0 }, { variant: 'a', exposed: 5000, converted: 2500 }]);
  assert.equal(loneTest.leader, null);

  // The control has no exposure but two variants do: no comparator, no leader, no p-value that means anything.
  const noControl = analyze([{ variant: 'control', exposed: 0, converted: 0 }, { variant: 'a', exposed: 1000, converted: 100 }, { variant: 'b', exposed: 1000, converted: 300 }]);
  assert.deepEqual([noControl.leader, noControl.reliable, noControl.significant], [null, false, false]);
  assert.ok(noControl.variants.every((v) => v.bayesian.probBeatControl === null), 'nothing to beat');
  assert.equal(noControl.minSampleSizePerVariant, null);

  // The control key is not among the arms at all: the first one by name plays the control, as before.
  const named = analyze([{ variant: 'x', exposed: 2000, converted: 200 }, { variant: 'y', exposed: 2000, converted: 300 }], { control: 'control' });
  assert.equal(named.control, 'x');
  assert.equal(named.leader, 'y');

  // Two exposed variants besides the control, one empty: the divisor is 2 (3 exposed arms - 1), not 3.
  const three = analyze([{ variant: 'control', exposed: 2000, converted: 200 }, { variant: 'a', exposed: 2000, converted: 244 }, { variant: 'b', exposed: 2000, converted: 200 }, { variant: 'c', exposed: 0, converted: 0 }]);
  assert.equal(three.alphaPerComparison, 0.025);
  assert.equal(three.variants.find((v) => v.variant === 'a')!.frequentist!.significant, false);
});

test('analyze: reliable is false while an exposed arm is too thin, and says why leader is null', () => {
  const thin = analyze([{ variant: 'control', exposed: 10, converted: 0 }, { variant: 'a', exposed: 10, converted: 4 }, { variant: 'b', exposed: 0, converted: 0 }]);
  assert.deepEqual([thin.reliable, thin.leader], [false, null]);
  const solid = analyze([{ variant: 'control', exposed: 10000, converted: 1000 }, { variant: 'a', exposed: 10000, converted: 1200 }]);
  assert.deepEqual([solid.reliable, solid.leader], [true, 'a']);
});

test('analyze: the sample size takes the adjusted level, so it is not optimistic from 3 arms', () => {
  const two = analyze([{ variant: 'control', exposed: 100, converted: 10 }, { variant: 'a', exposed: 100, converted: 10 }]);
  const four = analyze([{ variant: 'control', exposed: 100, converted: 10 }, { variant: 'a', exposed: 100, converted: 10 }, { variant: 'b', exposed: 100, converted: 10 }, { variant: 'c', exposed: 100, converted: 10 }]);
  assert.equal(two.minSampleSizePerVariant, minSampleSize(0.1, 0.1, 0.05));
  assert.equal(four.minSampleSizePerVariant, minSampleSize(0.1, 0.1, 0.05 / 3));
  assert.ok(four.minSampleSizePerVariant! > two.minSampleSizePerVariant!);
  // 16 000 per arm: enough for 0.05 (14 749), not for 0.05 / 3.
  const arm = (variant: string) => ({ variant, exposed: 16000, converted: 1600 });
  assert.equal(analyze([arm('control'), arm('a')]).sampleSizeReached, true);
  assert.equal(analyze([arm('control'), arm('a'), arm('b'), arm('c')]).sampleSizeReached, false);
});

test('twoProportion: the interval is (1 - alpha) at the level it is given, 97.5 % when analyze splits 5 % over two variants', () => {
  const c = { variant: 'control', exposed: 10000, converted: 1000 }, t = { variant: 'a', exposed: 10000, converted: 1200 };
  const at05 = twoProportion(c, t, 0.05), at025 = twoProportion(c, t, 0.025);
  assert.ok(at025.ci[0] < at05.ci[0] && at025.ci[1] > at05.ci[1], 'wider at the adjusted level');
  const three = analyze([c, t, { variant: 'b', exposed: 10000, converted: 1000 }]);
  assert.deepEqual(three.variants.find((v) => v.variant === 'a')!.frequentist!.ci, at025.ci);
});

test('sample ratio mismatch: weights as the evaluator applies them, strict threshold, unexpected variants', () => {
  assert.deepEqual(effectiveWeights([{ key: 'a', weight: 50 }, { key: 'b', weight: 50 }]), { a: 0.5, b: 0.5 });
  const short = effectiveWeights([{ key: 'a', weight: 30 }, { key: 'b', weight: 30 }]);
  close(short.a, 0.3, 1e-12); close(short.b, 0.7, 1e-12); // the last variant takes what is left, like evaluateFlag
  assert.deepEqual(effectiveWeights([{ key: 'a', weight: 100 }, { key: 'b', weight: 100 }]), { a: 1, b: 0 });
  const half = [{ key: 'a', weight: 50 }, { key: 'b', weight: 50 }];
  const arms = (x: number, y: number) => [{ variant: 'a', exposed: x, converted: 0 }, { variant: 'b', exposed: y, converted: 0 }];
  const even = sampleRatio(arms(5000, 5000), half)!;
  assert.equal(even.pValue, 1);
  assert.equal(even.mismatch, false);
  // 10 000 exposures: a gap of 164 is p = 0.00104 (not flagged), 165 is p = 0.00097 (flagged)
  assert.equal(sampleRatio(arms(5164, 4836), half)!.mismatch, false);
  assert.equal(sampleRatio(arms(5165, 4835), half)!.mismatch, true);
  assert.equal(sampleRatio(arms(5200, 4800), half)!.mismatch, true);
  // nobody exposed: nothing to test; a variant that should get nobody but did: flagged at once
  assert.equal(sampleRatio(arms(0, 0), half), null);
  const stray = sampleRatio(arms(100, 3), [{ key: 'a', weight: 100 }, { key: 'b', weight: 0 }])!;
  assert.equal(stray.mismatch, true);
  assert.equal(stray.pValue, 0);
  // a single variant that is expected and exposed: no test; no weights: no field
  assert.equal(sampleRatio([{ variant: 'a', exposed: 10, converted: 0 }], [{ key: 'a', weight: 100 }]), null);
  assert.equal(analyze(arms(10, 10)).sampleRatio, null);
  assert.equal(analyze(arms(5200, 4800), { weights: half }).sampleRatio!.mismatch, true);
});
