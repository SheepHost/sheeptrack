// Generates test-vectors/flags.json: every SDK must reproduce these results exactly.
import { evaluateFlag, murmur3, type FlagDefinition } from './flags.js';

const flags: FlagDefinition[] = [
  { key: 'new-checkout', active: true, rollout_percent: 30, groups: [] },
  { key: 'off-flag', active: false, rollout_percent: 100, groups: [] },
  { key: 'android-only', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: '$platform', operator: 'eq', value: 'android' }, { property: 'app_version', operator: 'semver_gte', value: '1.4.0' }] }] },
  { key: 'fr-or-beta', active: true, rollout_percent: 0, groups: [{ conditions: [{ property: 'country', operator: 'in', value: ['FR', 'BE'] }], rollout_percent: 50 }, { conditions: [{ property: 'plan', operator: 'eq', value: 'beta' }], rollout_percent: 100 }] },
  { key: 'pricing-test', active: true, rollout_percent: 100, groups: [], variants: [{ key: 'control', weight: 50 }, { key: 'a', weight: 25 }, { key: 'b', weight: 25 }], payloads: { a: { price: 9 }, b: { price: 12 } } },
  { key: 'email-domain', active: true, rollout_percent: 100, groups: [{ conditions: [{ property: 'email', operator: 'regex', value: '@sheephost\\.fr$' }] }, { conditions: [{ property: 'age', operator: 'gte', value: 18 }, { property: 'name', operator: 'is_set' }], variant: 'x' }], variants: [{ key: 'x', weight: 100 }] },
];
const users = Array.from({ length: 40 }, (_, i) => `user-${i}`).concat(['anon_9f3c1a', 'éàü-ünicode', '']);
const propsets: Record<string, unknown>[] = [
  {},
  { $platform: 'android', app_version: '1.4.2', country: 'FR' },
  { $platform: 'android', app_version: '1.3.9', plan: 'beta' },
  { $platform: 'web', country: 'BE', email: 'a@sheephost.fr' },
  { age: 20, name: 'Ane' },
  { email: 'x'.repeat(1100) + '@sheephost.fr' },
];
const cases = [];
for (const flag of flags) for (const u of users) for (let p = 0; p < propsets.length; p++)
  cases.push({ flag: flag.key, distinct_id: u, props: p, result: evaluateFlag(flag, u, propsets[p]) });
console.log(JSON.stringify({
  murmur3: ['', 'hello', 'The quick brown fox jumps over the lazy dog', 'new-checkout.user-1', 'éàü'].map((s) => ({ input: s, hash: murmur3(s) })),
  flags, propsets, cases,
}, null, 0));
