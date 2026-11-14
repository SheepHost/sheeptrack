// Feature flag rules + evaluation. The reference implementation: server, web SDK and Kotlin SDK must give
// identical results on test-vectors/flags.json (CDC "Feature flags" acceptance test).

export type Operator =
  | 'eq' | 'neq' | 'in' | 'nin' | 'contains' | 'ncontains' | 'regex'
  | 'gt' | 'gte' | 'lt' | 'lte' | 'semver_gte' | 'semver_lt' | 'is_set' | 'is_not_set';

export interface Condition {
  /** Person/event property name ('$platform', 'app_version', 'country', ...). '$cohort' makes the flag server_only. */
  property: string;
  operator: Operator;
  value?: unknown;
}

/** Conditions inside a group are AND-ed; groups are tried in order and the first matching group decides. */
export interface ConditionGroup {
  conditions: Condition[];
  /** Overrides FlagDefinition.rollout_percent for users matching this group. */
  rollout_percent?: number;
  /** Forces a variant for this group (multivariate flags). */
  variant?: string;
}

export interface FlagDefinition {
  key: string;
  active: boolean;
  rollout_percent: number; // 0..100
  groups: ConditionGroup[];
  variants?: { key: string; weight: number }[]; // weights sum to 100
  payloads?: Record<string, unknown>; // by variant key, or 'true' for boolean flags
  /** true when rules reference cohorts / id lists: never sent to SDKs, evaluated by POST /i/v1/flags (SEC-16). */
  server_only?: boolean;
}

export interface FlagResult {
  enabled: boolean;
  variant?: string;
  payload?: unknown;
}

/** MurmurHash3 x86 32-bit, seed 0, over UTF-8 bytes. Trivial to port (Kotlin: same algorithm on ByteArray). */
export function murmur3(input: string, seed = 0): number {
  const bytes = new TextEncoder().encode(input);
  let h = seed >>> 0;
  const c1 = 0xcc9e2d51, c2 = 0x1b873593;
  const n = bytes.length & ~3;
  for (let i = 0; i < n; i += 4) {
    let k = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    k = Math.imul(k, c1); k = (k << 15) | (k >>> 17); k = Math.imul(k, c2);
    h ^= k; h = (h << 13) | (h >>> 19); h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  switch (bytes.length & 3) {
    case 3: k ^= bytes[n + 2] << 16; // fallthrough
    case 2: k ^= bytes[n + 1] << 8; // fallthrough
    case 1: k ^= bytes[n]; k = Math.imul(k, c1); k = (k << 15) | (k >>> 17); k = Math.imul(k, c2); h ^= k;
  }
  h ^= bytes.length;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

/** Stable bucket in [0, 1) for (flag, user, salt). */
export function bucket(flagKey: string, distinctId: string, salt = ''): number {
  return murmur3(`${flagKey}.${distinctId}${salt}`) / 4294967296;
}

function semverCmp(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export function matchCondition(c: Condition, props: Record<string, unknown>): boolean {
  const v = props[c.property];
  if (c.operator === 'is_set') return v !== undefined && v !== null;
  if (c.operator === 'is_not_set') return v === undefined || v === null;
  if (v === undefined || v === null) return false;
  const s = String(v);
  const list = Array.isArray(c.value) ? c.value.map(String) : [String(c.value)];
  switch (c.operator) {
    case 'eq': return s === String(c.value);
    case 'neq': return s !== String(c.value);
    case 'in': return list.includes(s);
    case 'nin': return !list.includes(s);
    case 'contains': return s.toLowerCase().includes(String(c.value).toLowerCase());
    case 'ncontains': return !s.toLowerCase().includes(String(c.value).toLowerCase());
    // Fail closed on long inputs (anti-ReDoS, no truncation differential). Patterns MUST be validated (safe-regex) when a flag is saved.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- pattern is admin-defined and vetted at save time by the server (regexProblem); input capped at 1024, pattern capped at 200 here
    case 'regex': if (s.length > 1024 || String(c.value).length > 200) return false; try { return new RegExp(String(c.value)).test(s); } catch { return false; }
    case 'gt': return Number(v) > Number(c.value);
    case 'gte': return Number(v) >= Number(c.value);
    case 'lt': return Number(v) < Number(c.value);
    case 'lte': return Number(v) <= Number(c.value);
    case 'semver_gte': return semverCmp(s, String(c.value)) >= 0;
    case 'semver_lt': return semverCmp(s, String(c.value)) < 0;
  }
}

/** Evaluates one flag. props must include person traits + context ($platform, app_version, country...). */
export function evaluateFlag(flag: FlagDefinition, distinctId: string, props: Record<string, unknown> = {}): FlagResult {
  if (!flag.active) return { enabled: false };
  const groups = flag.groups.length ? flag.groups : [{ conditions: [] } as ConditionGroup];
  const group = groups.find((g) => g.conditions.every((c) => matchCondition(c, props)));
  if (!group) return { enabled: false };
  const rollout = group.rollout_percent ?? flag.rollout_percent;
  if (bucket(flag.key, distinctId) * 100 >= rollout) return { enabled: false };
  if (!flag.variants?.length) return withPayload({ enabled: true }, flag.payloads?.['true']);
  let variant = group.variant;
  if (!variant) {
    const b = bucket(flag.key, distinctId, '.variant') * 100;
    let acc = 0;
    variant = flag.variants[flag.variants.length - 1].key;
    for (const v of flag.variants) { acc += v.weight; if (b < acc) { variant = v.key; break; } }
  }
  return withPayload({ enabled: true, variant }, flag.payloads?.[variant]);
}

// Omit absent payloads so results compare equal across languages (no undefined/null ambiguity).
function withPayload(r: FlagResult, payload: unknown): FlagResult {
  return payload === undefined ? r : { ...r, payload };
}
