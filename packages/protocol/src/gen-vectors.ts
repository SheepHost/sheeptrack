// Generates test-vectors/flags.json: every SDK must reproduce these results exactly.
import { evaluateFlag, murmur3, semverCmp, type FlagDefinition } from './flags.js';

const flags: FlagDefinition[] = [
  { key: 'new-checkout', active: true, rollout_percent: 30, groups: [] },
  { key: 'off-flag', active: false, rollout_percent: 100, groups: [] },
  { key: 'android-only', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: '$platform', operator: 'eq', value: 'android' }, { property: 'app_version', operator: 'semver_gte', value: '1.4.0' }] }] },
  { key: 'fr-or-beta', active: true, rollout_percent: 0, groups: [{ conditions: [{ property: 'country', operator: 'in', value: ['FR', 'BE'] }], rollout_percent: 50 }, { conditions: [{ property: 'plan', operator: 'eq', value: 'beta' }], rollout_percent: 100 }] },
  { key: 'pricing-test', active: true, rollout_percent: 100, groups: [], variants: [{ key: 'control', weight: 50 }, { key: 'a', weight: 25 }, { key: 'b', weight: 25 }], payloads: { a: { price: 9 }, b: { price: 12 } } },
  { key: 'email-domain', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'email', operator: 'regex', value: '@example\\.com$' }] }, { conditions: [{ property: 'age', operator: 'gte', value: 18 }, { property: 'name', operator: 'is_set' }], variant: 'x' }], variants: [{ key: 'x', weight: 100 }] },
  { key: 'semver-gate', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'app_version', operator: 'semver_gte', value: '2.0.0' }] }] },
  { key: 'semver-legacy', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'app_version', operator: 'semver_lt', value: '1.4.0' }] }] },
  // JSON nulls where a field is optional: they mean "not set" (?? and ?. in evaluateFlag), a null weight counts as 0, a null payload is a payload.
  { key: 'json-nulls', active: true, rollout_percent: 60, groups: [{ conditions: [{ property: 'plan', operator: 'eq', value: 'beta' }], rollout_percent: null, variant: null }, { conditions: [], variant: '' }],
    variants: [{ key: 'zero', weight: null }, { key: 'half', weight: 50 }, { key: 'rest', weight: 50 }], payloads: { half: null, rest: [1, { a: null }] } } as unknown as FlagDefinition,
];
const users = Array.from({ length: 40 }, (_, i) => `user-${i}`).concat(['anon_9f3c1a', 'éàü-ünicode', '']);
const propsets: Record<string, unknown>[] = [
  {},
  { $platform: 'android', app_version: '1.4.2', country: 'FR' },
  { $platform: 'android', app_version: '1.3.9', plan: 'beta' },
  { $platform: 'web', country: 'BE', email: 'a@example.com' },
  { age: 20, name: 'Ane' },
  { email: 'x'.repeat(1100) + '@example.com' },
  { app_version: 'v2.1.0' },
  { app_version: '1.4.0-rc1' },
  { app_version: '1.4' },
  { app_version: '1.10.0' },
  { app_version: 'beta' },
];
// Pairs for the version comparison itself; `cmp` is exactly -1, 0 or 1 and every SDK suite asserts that exact value.
const semverPairs: [string, string][] = [
  ['v2.1.0', '2.0.0'], ['V2.0.0', '2.0.0'], ['1.4.0-rc1', '1.4.0'], ['1.4.0', '1.4.0-rc1'], ['1.4', '1.4.0'], ['1.4', '1.4.1'],
  ['1.10.0', '1.9.0'], ['1.9.0', '1.10.0'], ['2', '1.99.99'], ['1.4.0+build5', '1.4.0'], ['1.4.0-rc1+b', '1.4.0-rc1'], ['1.4.0-rc1', '1.4.0-rc2'],
  ['1.4.0-rc.2', '1.4.0-rc.10'], ['1.4.0-alpha', '1.4.0-1'], ['1.4.0-alpha', '1.4.0-alpha.1'], ['1.4.0-beta', '1.4.0-alpha'],
  ['1.4.0-', '1.4.0'], ['1.4.2-rc1', '1.4.1'], ['abc', '0.0.0'], ['abc', '1.0.0'], ['', '0.0.0'], ['1.x.3', '1.0.3'],
  ['2rc1', '2.0.0'], ['01.4.0', '1.4.0'], ['99999999999.0.0', '99999999998.9.9'], ['1.2.3.4', '1.2.3'], [' 1.0.0 ', '1.0.0'],
  // Trim is ASCII-only (space, \t, \r, \n): U+FEFF and U+001C..U+001F are NOT stripped, in every runtime.
  ['\uFEFF1.0.0', '1.0.0'], ['1.0.0\uFEFF', '1.0.0'], ['\u001C1.0.0', '1.0.0'], ['1.0.0\u001C', '1.0.0'], ['\u001F2.0.0', '1.0.0'],
  // Trailing: a pre-release made only of such a character stays a (non-empty) pre-release, so it sorts below 1.0.0.
  ['1.0.0-\uFEFF', '1.0.0'], ['1.0.0-\u001C', '1.0.0'],
  ['\t\r\n 1.0.0 \n\r\t', '1.0.0'], ['\uFEFFv1.0.0', '1.0.0'], [' v1.0.0', '1.0.0'],
  // No dash, no pre-release: "1.4.0rc1" and "1.4.0.rc1" both equal 1.4.0.
  ['1.4.0rc1', '1.4.0'], ['1.4.0.rc1', '1.4.0'],
];
const semver = semverPairs.map(([a, b]) => ({ a, b, cmp: semverCmp(a, b) }));
const cases = [];
for (const flag of flags) for (const u of users) for (let p = 0; p < propsets.length; p++)
  cases.push({ flag: flag.key, distinct_id: u, props: p, result: evaluateFlag(flag, u, propsets[p]) });
console.log(JSON.stringify({
  murmur3: ['', 'hello', 'The quick brown fox jumps over the lazy dog', 'new-checkout.user-1', 'éàü'].map((s) => ({ input: s, hash: murmur3(s) })),
  flags, propsets, cases, semver,
}, null, 0));
