import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { murmur3, evaluateFlag, bucket } from './flags.js';

test('murmur3 known values', () => {
  assert.equal(murmur3(''), 0);
  assert.equal(murmur3('hello'), 0x248bfa47);
  assert.equal(murmur3('The quick brown fox jumps over the lazy dog'), 0x2e4ff723);
});

test('rollout is stable and close to target on 100k ids', () => {
  let on = 0;
  for (let i = 0; i < 100_000; i++) if (evaluateFlag({ key: 'k', active: true, rollout_percent: 10, groups: [] }, `u${i}`).enabled) on++;
  assert.ok(Math.abs(on / 100_000 - 0.1) < 0.005, `got ${on}`);
  assert.equal(bucket('k', 'u1'), bucket('k', 'u1'));
});

test('vectors file matches reference implementation', () => {
  const v = JSON.parse(readFileSync(new URL('../test-vectors/flags.json', import.meta.url), 'utf8'));
  for (const c of v.cases) assert.deepEqual(evaluateFlag(v.flags.find((f: { key: string }) => f.key === c.flag), c.distinct_id, v.propsets[c.props]), c.result);
});
