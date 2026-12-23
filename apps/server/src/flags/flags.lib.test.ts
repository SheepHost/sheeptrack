import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { MAX_CONDITIONS_PER_FLAG, MAX_LIST_VALUES, MAX_VALUE_LENGTH, effectiveActive, regexProblem, toFlagDefinition, validateRules } from './flags.lib.js';

test('regexProblem refuses nested quantifiers, backreferences, long and invalid patterns', () => {
  for (const p of ['(a+)+$', '(a*)*', '(.*)*x', '(a|b+){2,}', '((a+)b)+', '(?:a+)*', '(a{1,5}){1,5}', '(a+)(b)\\2', '^(a|a)+$', '(a|ab)*c', '(x|y){2,}', '(?<x>a)\\k<x>', 'a'.repeat(201), '(unclosed']) {
    assert.ok(regexProblem(p), p);
  }
});

test('regexProblem: an alternation or a repeat nested at any depth counts for every group around it', () => {
  // Found by review: the alternation was only known to the innermost group, so these slipped through (84 s on 28 "a" and a "b").
  for (const p of ['((a|a))+$', '(?:(a|a))*$', '(((a|a)))+$', '((a|a)b?)*$', '(?:x(?:y|y))+', '(?:a?b?)+c', '(ab?)*', '(x?){2,}', '((a+))+', '(?:(?:.*))*x', '(?=(a|a))+', '(?<n>(a|a)){1,}']) {
    assert.ok(regexProblem(p), p);
  }
});

test('regexProblem: exact counts are repeats too when the group holds an unbounded repeat or too many alternations', () => {
  // (a|a){26}$ took 4.8 s, (.*a){12}$ on 31 characters 6.6 s.
  for (const p of ['(a|a){26}$', '(.*a){12}$', '(a+){2}', '(\\d+\\.){3}\\d+', '((a|a){5}){5}', '(a|a)'.repeat(13), '(a|b){2,5}', '(\\w+|x){2}', '([a-z]*,){2}', '(a+?){3}', '(.*?a){12}', '(a?){25}a{25}$', '(a?){13}', 'a?'.repeat(13), '(a|b)?'.repeat(7)]) {
    assert.ok(regexProblem(p), p);
  }
});

test('regexProblem: the polynomial blow-ups it can see (the input is capped at 1024 characters, not 30)', () => {
  // Minutes at 1024 characters, measured under Node 24: none of them is an alternation or a nested group.
  for (const p of ['.*.*x', '.*.*.*x', '\\d+\\d+x', '[a-z]+[a-z]+[a-z]+!', 'a*a*a*a*b', '\\s*\\s*x', '.*a.*a.*b', '.*a.*b.*c.*d', '.+x.+y.+z', 'a*b*c*d*e', '(a)*(b)*(c)*(d)*']) {
    assert.ok(regexProblem(p), p);
  }
  for (const p of ['^\\s*\\w+\\s*=\\s*\\w+\\s*$', '^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$', '.*foo', 'foo.*bar', '^.*@.*$', '\\d+\\.\\d+\\.\\d+', 'a*b*c*', 'a+b?c*d+', '^(\\w+)\\s+(\\w+)$', 'x*y*z*']) {
    assert.equal(regexProblem(p), undefined, p);
  }
});

test('regexProblem accepts ordinary patterns', () => {
  for (const p of ['^1\\.[0-9]+\\.\\d+$', '^(fr|en|de)-[A-Z]{2}$', '^(fr|en)-[A-Z]{2}$', '(foo|bar)?baz', '^[a-z0-9._%+-]+@example\\.com$', '(ab){3}', '[(+*]+', '\\(a+\\)+', '^(a|b)$', '(a|b)?c', '(a|b){2}', '^(?:pro|team)-\\d+$',
    '^\\+?\\d{1,3}[\\s-]?\\(?\\d{3}\\)?[\\s-]?\\d{3}[\\s-]?\\d{4}$', '^https?://(www\\.)?example\\.(com|org|fr)(/.*)?$', '(?<major>\\d+)\\.(?<minor>\\d+)', '(?<=@)[a-z]+', '(?!test)\\w+', '^[^@\\s]+@[^@\\s]+$', 'a{2,3}b', '^(ab){2}c+$', 'a?'.repeat(12), '(a?){12}', '(a|b)(c|d)(e|f)', '[\\]a]+x', 'a*?b', '(?:ab)+', 'x{3}', '^(\\d{3}-){2}\\d{4}$']) {
    assert.equal(regexProblem(p), undefined, p);
  }
});

/**
 * Patterns known to blow up (or to look like they might), each with the kind of input that triggers it. The guard may refuse them or let
 * them through; what it lets through MUST be fast: a slow accepted pattern is a false negative of regexProblem, not a slow test.
 * Measured at 30 characters (what the review did) AND at 1024, the cap matchCondition really applies: polynomial blow-ups are invisible
 * at 30. Run in a vm with a timeout so that a hole in the guard fails the test instead of hanging it.
 */
test('regexProblem: every vicious pattern it accepts is fast on hostile input, 30 and 1024 characters long', () => {
  const rep = (c: string) => (n: number) => c.repeat(n);
  const aThenB = (n: number) => 'a'.repeat(n - 1) + 'b';
  const vicious: [string, (n: number) => string][] = [
    ...['(a+)+$', '(a*)*$', '(a|aa)+$', '(a|a)+$', '((a|a))+$', '(?:(a|a))*$', '(a|a){26}$', '(a|a){12}$', '(a|a){30}$', '((a|a){5}){5}$', '(a|b|ab)*$', '^(a+)+$', '(a{1,30}){1,30}$', '(a+){2,}$', '^(a|b)*?$', '(?:a+|b+)*c',
      '^(?:a|a?)+$', '(a?){25}a{25}$', '^(a?){30}a{30}$', '^(a|[a-z])*$', '^' + 'a?'.repeat(30) + 'a'.repeat(30) + '$'].map((p): [string, (n: number) => string] => [p, aThenB]),
    ['(.*a){12}$', (n) => 'a'.repeat(n - 1) + '!'], ['(.*a){3}$', (n) => 'a'.repeat(n - 1) + '!'], ['(.*)*$', (n) => 'a'.repeat(n - 1) + '\n'], ['(.*?)*$', (n) => 'a'.repeat(n - 1) + '\n'],
    ['^(\\w+\\s?)*$', (n) => 'a'.repeat(n - 1) + '!'], ['^([a-zA-Z0-9]+)*$', (n) => 'a'.repeat(n - 1) + '!'], ['^(([a-z])+.)+[A-Z]([a-z])+$', (n) => 'a'.repeat(n - 1) + '!'],
    ['(x+x+)+y', rep('x')], ['(.+)+x', rep('a')], ['^(\\d+)*$', (n) => '1'.repeat(n - 1) + 'x'], ['(?=(a+)+b)a', rep('a')], ['^(\\d+\\.){3}\\d+$', (n) => '1'.repeat(n - 1) + 'x'],
    ['^' + '(a|a)'.repeat(12) + 'b$', (n) => 'a'.repeat(12) + 'bc' + 'a'.repeat(n)], ['^' + '(a|a)'.repeat(22) + 'b$', (n) => 'a'.repeat(22) + 'bc' + 'a'.repeat(n)],
    ['(a|a){12}b', aThenB], ['(a|a){12}b', rep('a')],
    // polynomial: nothing here is an alternation or a nested group
    ['.*.*x', rep('a')], ['.*.*.*x', rep('a')], ['.*.*.*.*.*x', rep('a')], ['\\d+\\d+\\d+x', rep('1')], ['a*a*a*a*b', rep('a')], ['[a-z]+[a-z]+[a-z]+!', rep('a')], ['.*a.*a.*b', rep('a')], ['\\s*\\s*\\s*x', rep(' ')],
    ['.+x.+y.+z', rep('x')], ['a*b*c*d*e', rep('a')], ['(a)*(b)*(c)*(d)*', rep('a')], ['^\\s*\\w+\\s*=\\s*\\w+\\s*$', (n) => 'a'.repeat(n - 1) + ' '], ['^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$', (n) => 'a'.repeat(n / 2) + '@' + 'a'.repeat(n / 2)],
    ['^.*@.*$', rep('@')], ['a*b*c*', rep('a')], ['^(\\w+)\\s+(\\w+)$', rep('a')], ['\\d+\\.\\d+\\.\\d+', rep('1')],
  ];
  // processor time, not the time on the clock: on a busy machine the test waits for its turn
  const run = (pattern: string, input: string) => {
    const t0 = process.cpuUsage();
    try { vm.runInNewContext('new RegExp(p).test(s)', { p: pattern, s: input }, { timeout: 10_000 }); } catch { return Infinity; }
    return process.cpuUsage(t0).user / 1e3;
  };
  let accepted = 0;
  for (const [pattern, input] of vicious) {
    if (regexProblem(pattern)) continue;
    accepted++;
    for (const [n, limit] of [[30, 200], [1024, 500]] as const) {
      const ms = run(pattern, input(n));
      assert.ok(ms < limit, `${pattern}: accepted, but ${ms === Infinity ? 'did not finish in 10 s' : `took ${ms.toFixed(0)} ms`} on ${n} characters`);
    }
  }
  assert.ok(accepted > 5 && accepted < vicious.length - 20, `the list must hold both patterns the guard refuses and patterns it lets through, or the test proves nothing (${accepted}/${vicious.length} accepted)`);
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

const cond = (n: number, operator = 'eq', value: unknown = 'x') => Array.from({ length: n }, (_, i) => ({ property: `p${i}`, operator, value }));

test('validateRules: total conditions per flag, just below and above the limit', () => {
  const groups = (total: number) => Array.from({ length: Math.ceil(total / 50) }, (_, g) => ({ conditions: cond(Math.min(50, total - g * 50)) }));
  assert.doesNotThrow(() => validateRules(groups(MAX_CONDITIONS_PER_FLAG), undefined, undefined));
  assert.throws(() => validateRules([...groups(MAX_CONDITIONS_PER_FLAG), { conditions: cond(1) }], undefined, undefined), /at most 200 conditions in total/);
  assert.throws(() => validateRules([{ conditions: cond(51) }], undefined, undefined), /at most 50/);
  assert.doesNotThrow(() => validateRules([{ conditions: [] }], undefined, undefined));
  assert.doesNotThrow(() => validateRules([], undefined, undefined));
});

test('validateRules: list size, value length and value types of a condition', () => {
  const one = (operator: string, value: unknown) => () => validateRules([{ conditions: [{ property: 'p', operator, value }] }], undefined, undefined);
  assert.doesNotThrow(one('in', Array.from({ length: MAX_LIST_VALUES }, (_, i) => String(i))));
  assert.throws(one('in', Array.from({ length: MAX_LIST_VALUES + 1 }, (_, i) => String(i))), /more than 500 values/);
  assert.doesNotThrow(one('contains', 'a'.repeat(MAX_VALUE_LENGTH)));
  assert.throws(one('contains', 'a'.repeat(MAX_VALUE_LENGTH + 1)), /at most 1024 characters/);
  assert.throws(one('in', ['ok', 'a'.repeat(MAX_VALUE_LENGTH + 1)]), /at most 1024 characters/);
  assert.throws(one('eq', { a: 1 }), /strings, numbers or booleans/);
  assert.throws(one('in', [['nested']]), /strings, numbers or booleans/);
  assert.doesNotThrow(one('gt', 5));
  assert.doesNotThrow(one('is_set', undefined));
  assert.doesNotThrow(one('eq', null));
});
