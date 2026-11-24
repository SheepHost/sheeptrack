import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveActive, regexProblem, toFlagDefinition, validateRules } from './flags.lib.js';

test('regexProblem refuses nested quantifiers, backreferences, long and invalid patterns', () => {
  for (const p of ['(a+)+$', '(a*)*', '(.*)*x', '(a|b+){2,}', '((a+)b)+', '(?:a+)*', '(a{1,5}){1,5}', '(a+)(b)\\2', '^(a|a)+$', '(a|ab)*c', '(x|y){2,}', '(?<x>a)\\k<x>', 'a'.repeat(201), '(unclosed']) {
    assert.ok(regexProblem(p), p);
  }
});

test('regexProblem accepts ordinary patterns', () => {
  for (const p of ['^1\\.[0-9]+\\.\\d+$', '^(fr|en|de)-[A-Z]{2}$', '(foo|bar)?baz', '^[a-z0-9._%+-]+@example\\.com$', '(ab){3}', '[(+*]+', '\\(a+\\)+', '^(a|b)$', '(a|b)?c', '(a|b){2}', '^(?:pro|team)-\\d+$']) {
    assert.equal(regexProblem(p), undefined, p);
  }
});

test('validateRules rejects unsafe regex, bad weights and unknown operators', () => {
  const g = (c: object) => [{ conditions: [c] }];
  assert.throws(() => validateRules(g({ property: 'email', operator: 'regex', value: '(a+)+$' }), undefined, undefined), /unsafe regex/);
  assert.throws(() => validateRules(g({ property: 'x', operator: 'nope' }), undefined, undefined), /operator/);
  assert.throws(() => validateRules([], [{ key: 'a', weight: 60 }, { key: 'b', weight: 30 }], undefined), /sum to 100/);
  assert.throws(() => validateRules([], [{ key: 'a', weight: 100 }], { zzz: 1 }), /not a declared variant/);
  assert.doesNotThrow(() => validateRules([{ conditions: [{ property: 'app_version', operator: 'semver_gte', value: '1.4.0' }], variant: 'a' }], [{ key: 'a', weight: 100 }], { a: { x: 1 } }));
});

test('effectiveActive: dependency chains, unknown keys and cycles', () => {
  const m = effectiveActive([
    { key: 'a', active: true }, { key: 'b', active: true, dependsOn: 'a' }, { key: 'c', active: true, dependsOn: 'off' },
    { key: 'off', active: false }, { key: 'd', active: true, dependsOn: 'c' }, { key: 'x', active: true, dependsOn: 'y' }, { key: 'y', active: true, dependsOn: 'x' },
    { key: 'ghost', active: true, dependsOn: 'missing' },
  ]);
  assert.deepEqual([...m].sort(), [['a', true], ['b', true], ['c', false], ['d', false], ['ghost', false], ['missing', false], ['off', false], ['x', false], ['y', false]]);
});

test('toFlagDefinition: row to wire shape, effective active, server_only kept, bad filters ignored', () => {
  const row = { key: 'f', active: true, rolloutPercent: 50, filters: [{ conditions: [] }], variants: null, payloads: null, serverOnly: true };
  assert.deepEqual(toFlagDefinition(row, false), { key: 'f', active: false, rollout_percent: 50, groups: [{ conditions: [] }], server_only: true });
  assert.deepEqual(toFlagDefinition({ ...row, filters: { not: 'an array' }, serverOnly: false }).groups, []);
  assert.equal(toFlagDefinition(row).active, true);
});

test('toFlagDefinition: non-array filters = no group, server_only and optional fields only when set', () => {
  const base = { key: 'f', active: true, rolloutPercent: 50, filters: { bogus: 1 }, variants: null, payloads: null, serverOnly: false };
  assert.deepEqual(toFlagDefinition(base), { key: 'f', active: true, rollout_percent: 50, groups: [] });
  const full = toFlagDefinition({ ...base, filters: [{ conditions: [] }], variants: [{ key: 'a', weight: 100 }], payloads: { a: 1 }, serverOnly: true });
  assert.equal(full.server_only, true);
  assert.equal(full.groups.length, 1);
  assert.deepEqual(full.variants, [{ key: 'a', weight: 100 }]);
});
