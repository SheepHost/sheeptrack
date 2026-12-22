import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateSize, flagShare, type EstimateInput } from './estimate.js';
import { minSampleSize } from './stats.js';

const half = [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }];
const base: EstimateInput = { baseline: 0.1, mde: 0.1, alpha: 0.05, variants: half, share: 1, people: 30_000, days: 30 };

test('sample per variant from minSampleSize, days from the smallest variant', () => {
  const r = estimateSize(base);
  assert.equal(r.perVariant, minSampleSize(0.1, 0.1, 0.05));
  assert.deepEqual([r.perDay, r.problem], [1000, null]);
  assert.equal(r.daysNeeded, Math.ceil(r.perVariant! / 500));
  assert.equal(estimateSize({ ...base, variants: [{ key: 'control', weight: 90 }, { key: 'test', weight: 10 }] }).daysNeeded, Math.ceil(r.perVariant! / 100));
  assert.equal(estimateSize({ ...base, share: 0.5 }).daysNeeded, Math.ceil(r.perVariant! / 250));
  assert.equal(estimateSize({ ...base, people: 1e9 }).daysNeeded, 1, 'never zero days');
});

test('three variants: the level is shared, as in the results; a variant at 0 is not one', () => {
  const three = [{ key: 'control', weight: 34 }, { key: 'a', weight: 33 }, { key: 'b', weight: 33 }];
  assert.equal(estimateSize({ ...base, variants: three }).perVariant, minSampleSize(0.1, 0.1, 0.025));
  assert.equal(estimateSize({ ...base, variants: [...half, { key: 'off', weight: 0 }] }).perVariant, minSampleSize(0.1, 0.1, 0.05));
});

test('every reason not to give a number', () => {
  assert.equal(estimateSize({ ...base, variants: [{ key: 'control', weight: 100 }, { key: 'test', weight: 0 }] }).problem, 'no_split');
  assert.equal(estimateSize({ ...base, share: 0 }).problem, 'zero_rollout');
  assert.equal(estimateSize({ ...base, baseline: null }).problem, 'no_history');
  assert.equal(estimateSize({ ...base, baseline: 0 }).problem, 'no_history');
  assert.equal(estimateSize({ ...base, baseline: 0.95, mde: 0.1 }).problem, 'too_high');
  const quiet = estimateSize({ ...base, people: 0 });
  assert.deepEqual([quiet.problem, quiet.daysNeeded, quiet.perVariant !== null], ['no_traffic', null, true]);
});

test('the share a flag lets in', () => {
  assert.deepEqual(flagShare({ rolloutPercent: 40, filters: [] }), { share: 0.4, targeted: false });
  assert.deepEqual(flagShare({ rolloutPercent: 40, filters: [{ conditions: [], rollout_percent: 10 }] }), { share: 0.1, targeted: false });
  assert.deepEqual(flagShare({ rolloutPercent: 0, filters: [{ conditions: [{}], rollout_percent: 100 }, { conditions: [{}] }] }), { share: 1, targeted: true });
});
