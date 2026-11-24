import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, bayesian, chiSquare, minSampleSize, normCdf, normInv, twoProportion } from './stats.js';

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
  assert.ok(a.significant && !a.sampleSizeReached && a.minSampleSizePerVariant === 14749);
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
