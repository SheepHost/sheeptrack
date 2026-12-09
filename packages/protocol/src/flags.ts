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

/** Compare two non-negative decimal digit strings of any length (no overflow): -1, 0 or 1. */
function cmpDigits(a: string, b: string): number {
  const x = a.replace(/^0+/, '');
  const y = b.replace(/^0+/, '');
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Semver precedence, forgiving about app version strings: a leading "v" is dropped, build metadata ("+...") is ignored,
 * the core is major.minor.patch (missing or non-numeric parts count as 0, "2rc1" reads as 2) and a pre-release
 * ("-rc1") sorts BELOW the same version without it. Pre-release identifiers follow the semver rules. Returns -1, 0 or 1.
 * Only a dash starts a pre-release: "1.4.0rc1" (no dash) and "1.4.0.rc1" (4th dot part, ignored) both read as 1.4.0, NOT as pre-releases.
 * Surrounding whitespace is trimmed ASCII-only (space, \t, \r, \n): String.trim() differs between runtimes (JS strips U+FEFF, Kotlin strips U+001C..U+001F).
 * Every SDK ports this 1:1 (see test-vectors/flags.json "semver").
 */
export function semverCmp(a: string, b: string): number {
  const parse = (raw: string): { core: string[]; pre: string[] } => {
    let s = raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/^[vV]/, '');
    const plus = s.indexOf('+');
    if (plus >= 0) s = s.slice(0, plus);
    const dash = s.indexOf('-');
    const pre = dash >= 0 ? s.slice(dash + 1) : '';
    const core = (dash >= 0 ? s.slice(0, dash) : s).split('.');
    return { core: [0, 1, 2].map((i) => /^\d+/.exec(core[i] ?? '')?.[0] ?? '0'), pre: pre === '' ? [] : pre.split('.') };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const c = cmpDigits(pa.core[i], pb.core[i]);
    if (c !== 0) return c;
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) return pa.pre.length === pb.pre.length ? 0 : pa.pre.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) { const c = cmpDigits(x, y); if (c !== 0) return c; }
    else if (nx !== ny) return nx ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return pa.pre.length === pb.pre.length ? 0 : pa.pre.length < pb.pre.length ? -1 : 1;
}

const valueList = (value: unknown): string[] => ([] as unknown[]).concat(value).map(String);

/** Compiled patterns, so a pattern is built once and not once per condition per evaluation. Bounded: emptied at 500 entries. Patterns have no g/y flag, so test() keeps no state. */
const regexCache = new Map<string, RegExp>();
function compiled(pattern: string): RegExp {
  let re = regexCache.get(pattern);
  if (!re) {
    if (regexCache.size > 499) regexCache.clear();
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- same vetted, length-capped pattern as the caller
    try { re = new RegExp(pattern); } catch { re = /(?!)/; } // an invalid pattern never matches
    regexCache.set(pattern, re);
  }
  return re;
}

export function matchCondition(c: Condition, props: Record<string, unknown>): boolean {
  const v = props[c.property];
  if (c.operator === 'is_set') return v !== undefined && v !== null;
  if (c.operator === 'is_not_set') return v === undefined || v === null;
  if (v === undefined || v === null) return false;
  const s = String(v);
  switch (c.operator) {
    case 'eq': return s === String(c.value);
    case 'neq': return s !== String(c.value);
    case 'in': return valueList(c.value).includes(s);
    case 'nin': return !valueList(c.value).includes(s);
    case 'contains': return s.toLowerCase().includes(String(c.value).toLowerCase());
    case 'ncontains': return !s.toLowerCase().includes(String(c.value).toLowerCase());
    // Fail closed on long inputs (anti-ReDoS, no truncation differential). Patterns MUST be validated (safe-regex) when a flag is saved.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- pattern is admin-defined and vetted at save time by the server (regexProblem); input capped at 1024, pattern capped at 200 here
    case 'regex': if (s.length > 1024 || String(c.value).length > 200) return false; return compiled(String(c.value)).test(s);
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
  if (!flag.variants?.length) return withPayload({ enabled: true }, ownValue(flag.payloads, 'true'));
  let variant = group.variant;
  if (!variant) {
    const b = bucket(flag.key, distinctId, '.variant') * 100;
    let acc = 0;
    variant = flag.variants[flag.variants.length - 1].key;
    for (const v of flag.variants) { acc += v.weight; if (b < acc) { variant = v.key; break; } }
  }
  return withPayload({ enabled: true, variant }, ownValue(flag.payloads, variant));
}

/** A property of a plain object, only if the object has it itself: `constructor` or `toString` are not payloads. */
export function ownValue<T>(o: Record<string, T> | undefined, k: string): T | undefined {
  return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

// Omit absent payloads so results compare equal across languages (no undefined/null ambiguity).
function withPayload(r: FlagResult, payload: unknown): FlagResult {
  return payload === undefined ? r : { ...r, payload };
}
