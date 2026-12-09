import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { murmur3, evaluateFlag, bucket, semverCmp } from './flags.js';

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

test('semver: leading v, pre-release below final, build metadata ignored', () => {
  assert.equal(semverCmp('v2.1.0', '2.0.0'), 1);
  assert.equal(semverCmp('1.4.0-rc1', '1.4.0'), -1);
  assert.equal(semverCmp('1.4', '1.4.0'), 0);
  assert.equal(semverCmp('1.10.0', '1.9.0'), 1);
  assert.equal(semverCmp('1.4.0+b1', '1.4.0'), 0);
  assert.equal(semverCmp('abc', '0.0.0'), 0);
  const gte = (v: string, c: string) => evaluateFlag({ key: 'k', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'app_version', operator: 'semver_gte', value: c }] }] }, 'u', { app_version: v }).enabled;
  assert.equal(gte('v2.1.0', '2.0.0'), true);
  assert.equal(gte('1.4.0-rc1', '1.4.0'), false);
  assert.equal(gte('1.4.0', '1.4.0-rc1'), true);
});

test('semver vectors', () => {
  const v = JSON.parse(readFileSync(new URL('../test-vectors/flags.json', import.meta.url), 'utf8'));
  assert.ok(v.semver.length > 20);
  for (const c of v.semver) assert.equal(semverCmp(c.a, c.b), c.cmp, `${c.a} vs ${c.b}`);
});

test('payloads: a variant named like an Object.prototype member has no payload unless it declares one', () => {
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const flag = { key: 'f', active: true, rollout_percent: 100, groups: [{ conditions: [], variant: k }], variants: [{ key: k, weight: 100 }] };
    const r = evaluateFlag(flag, 'u1');
    assert.deepEqual(r, { enabled: true, variant: k }, k);
    assert.equal('payload' in r, false, k);
    assert.deepEqual(evaluateFlag({ ...flag, payloads: { [k]: { a: 1 } } }, 'u1'), { enabled: true, variant: k, payload: { a: 1 } }, k);
  }
  const bool = { key: 'f', active: true, rollout_percent: 100, groups: [] };
  assert.equal('payload' in evaluateFlag(bool, 'u1'), false);
  assert.deepEqual(evaluateFlag({ ...bool, payloads: { true: 'on' } }, 'u1'), { enabled: true, payload: 'on' });
});

test('regex conditions: cached patterns give the same answers, invalid and over-long ones never match', () => {
  const f = (value: string): Parameters<typeof evaluateFlag>[0] => ({ key: 'k', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'p', operator: 'regex', value }] }] });
  for (let i = 0; i < 3; i++) {
    assert.equal(evaluateFlag(f('^a+$'), 'u', { p: 'aaa' }).enabled, true);
    assert.equal(evaluateFlag(f('^a+$'), 'u', { p: 'b' }).enabled, false);
    assert.equal(evaluateFlag(f('('), 'u', { p: 'a' }).enabled, false);
  }
  assert.equal(evaluateFlag(f('a'), 'u', { p: 'a'.repeat(1025) }).enabled, false);
  assert.equal(evaluateFlag(f('a'), 'u', { p: 'a'.repeat(1024) }).enabled, true);
  assert.equal(evaluateFlag(f('a'.repeat(201)), 'u', { p: 'a'.repeat(201) }).enabled, false);
  for (let i = 0; i < 600; i++) assert.equal(evaluateFlag(f(`^x${i}$`), 'u', { p: `x${i}` }).enabled, true); // cache turnover
  assert.equal(evaluateFlag(f('^a+$'), 'u', { p: 'aa' }).enabled, true);
});
