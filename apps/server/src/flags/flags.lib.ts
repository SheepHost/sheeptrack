// Pure flag helpers (unit-tested in flags.lib.test.ts): regex safety, definition validation, dependent flags.
import { BadRequestException } from '@nestjs/common';
import type { FlagDefinition, Operator } from '@sheeptrack/protocol';
import type { FeatureFlag } from '../generated/prisma/client.js';
import { isObject as isObj } from '../ingest/ingest.lib.js';

export const MAX_REGEX_LENGTH = 200;
/** Limits checked when a flag is saved: the public flags route evaluates every active flag of the project on each call. */
export const MAX_GROUPS = 20;
export const MAX_CONDITIONS_PER_GROUP = 50;
export const MAX_CONDITIONS_PER_FLAG = 200;
export const MAX_LIST_VALUES = 500;
export const MAX_VALUE_LENGTH = 1024;
export const MAX_FLAGS_PER_PROJECT = 1000;

/** Budget of choices (log2 of the number of ways the alternations and optional parts of a pattern can be tried): 2^12 = 4096 paths at most. */
const MAX_ALT_BITS = 12;

/** `run`: the unbounded repeats that follow each other with nothing mandatory in between (".*a*\\d+"): what they match can overlap, which makes the time polynomial. */
interface Frame { alt: boolean; unbounded: boolean; branches: number; bits: number; run: string[] }
const frame = (): Frame => ({ alt: false, unbounded: false, branches: 1, bits: 0, run: [] });

/** Polynomial blow-ups the scanner can see cheaply (it cannot tell whether two expressions overlap, so it only counts): see regexProblem. */
const MAX_ADJACENT_REPEATS = 3;
const MAX_DOT_REPEATS = 2;

/** What follows an atom or a group: nothing, `?`, an unbounded repeat (`*`, `+`, `{n,}`, `{n,m}`), or an exact count `{n}`. */
function quantifierAt(p: string, i: number): { kind: 'none' | 'optional' | 'repeat' | 'count'; count: number; len: number } {
  const c = p[i];
  const lazy = (len: number) => (p[i + len] === '?' ? len + 1 : len); // "*?", "+?", "{2,}?", "??": the trailing ? only changes the matching order
  if (c === '*' || c === '+') return { kind: 'repeat', count: Infinity, len: lazy(1) };
  if (c === '?') return { kind: 'optional', count: 1, len: lazy(1) };
  if (c === '{') {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i, i + 24));
    if (m) return m[2] === undefined ? { kind: 'count', count: Number(m[1]), len: lazy(m[0].length) } : { kind: 'repeat', count: m[3] ? Number(m[3]) : Infinity, len: lazy(m[0].length) };
  }
  return { kind: 'none', count: 1, len: 0 };
}

/**
 * Anti-ReDoS check run when a flag is saved (matchCondition only caps the input at 1024 characters, it cannot make a bad pattern safe).
 * Refuses: length > 200, invalid syntax, backreferences, a repeated group (`*`, `+`, `{n,}`, `{n,m}`) that contains an unbounded repeat
 * ("(a+)+", "(a*)*", "(a|b+){2,}", "(.*)*", "(a+){1,5}") or an alternation, however deeply nested ("(a|a)+", "((a|a))+", "(?:(a|ab))*"),
 * a group with an exact count `{n}` (n >= 2) that contains an unbounded repeat ("(.*a){12}"), and too many alternations tried one after
 * the other or under an exact count ("(a|a){26}", twenty "(a|a)" in a row), and as many optional parts ("(a?){25}a{25}", twenty-five "a?" in
 * a row): the branches may overlap and the time then grows exponentially (each optional part counts as one binary choice). A group is judged on everything inside it, nested groups included.
 * Polynomial blow-ups (".*.*.*x", "a*a*a*a*b": the input is capped at 1024 characters, which is still minutes) are only caught in their
 * obvious forms: the same expression repeated twice in a row ("\\d+\\d+"), four unbounded repeats in a row, three or more ".*" / ".+".
 * Overlapping but different expressions ("\\w+[0-9]*\\d+x") get through: bounding them takes a lower input cap in matchCondition.
 * shortcut: heuristic scanner instead of a regex-AST analysis; upgrade if admins start writing exotic patterns. flags.lib.test.ts
 * runs every accepted pattern of a list of known vicious ones on hostile input and fails when one is slow.
 */
export function regexProblem(pattern: string): string | undefined {
  if (pattern.length > MAX_REGEX_LENGTH) return `longer than ${MAX_REGEX_LENGTH} characters`;
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- syntax check only (never executed), length capped just above; nested-quantifier scan follows
  try { new RegExp(pattern); } catch { return 'invalid syntax'; }
  if (/\\(?:[1-9]|k<)/.test(pattern.replaceAll('\\\\', ''))) return 'backreferences are not allowed';
  const stack: Frame[] = [frame()]; // [0] is the whole pattern
  const top = () => stack[stack.length - 1];
  let dotRepeats = 0;
  let inClass = false;
  /** An atom (text `src`) and what follows it. Returns the reason to refuse the pattern, if any. */
  const atom = (src: string, q: ReturnType<typeof quantifierAt>): string | undefined => {
    const f = top();
    if (q.kind === 'repeat') {
      f.unbounded = true;
      if (f.run[f.run.length - 1] === src) return 'the same repeated expression twice in a row is not allowed';
      f.run.push(src);
      if (f.run.length >= MAX_ADJACENT_REPEATS + 1) return 'too many adjacent repeats';
      if (src === '.' && ++dotRepeats > MAX_DOT_REPEATS) return 'too many ".*" repeats';
    } else if (q.kind === 'optional') f.bits += 1; // "a?" is a choice too: twenty of them in a row, then twenty "a", is 2^20 paths
    else f.run = [];
    return f.bits > MAX_ALT_BITS ? 'too many alternations or optional parts that may overlap' : undefined;
  };
  let classStart = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    // An escape or a character class is an atom like any other: its own quantifier ("\d+", "[a-z]*") counts as an unbounded repeat.
    if (c === '\\') {
      const q = quantifierAt(pattern, i + 2);
      if (!inClass) { const why = atom(pattern.slice(i, i + 2), q); if (why) return why; i += 1 + q.len; } else i++;
      continue;
    }
    if (inClass) {
      if (c === ']') { inClass = false; const q = quantifierAt(pattern, i + 1); const why = atom(pattern.slice(classStart, i + 1), q); if (why) return why; i += q.len; }
      continue;
    }
    if (c === '[') { inClass = true; classStart = i; continue; }
    if (c === '(') {
      stack.push(frame());
      if (pattern[i + 1] === '?') { // (?: (?= (?! (?<= (?<! (?<name>
        const m = /^\?(?:[:=!]|<[=!]|<[^>]*>)/.exec(pattern.slice(i + 1, i + 130));
        if (m) i += m[0].length;
      }
      continue;
    }
    if (c === '|') { if (stack.length > 1) { top().branches++; top().alt = true; top().run = []; } continue; }
    if (c === ')' && stack.length > 1) {
      const g = stack.pop()!;
      const parent = top();
      const q = quantifierAt(pattern, i + 1);
      i += q.len;
      const bits = g.bits + Math.log2(g.branches);
      if (q.kind === 'repeat' && (g.alt || g.bits > 0)) return 'repeated groups with alternations or optional parts are not allowed';
      if ((q.kind === 'repeat' || (q.kind === 'count' && q.count >= 2)) && g.unbounded) return 'nested quantifiers are not allowed';
      parent.alt ||= g.alt;
      parent.unbounded ||= g.unbounded || q.kind === 'repeat';
      parent.bits += q.kind === 'count' ? bits * q.count : q.kind === 'optional' ? bits + 1 : bits;
      if (parent.bits > MAX_ALT_BITS) return 'too many alternations or optional parts that may overlap';
      const why = atom(`(group ${i})`, q); // a repeated group is an adjacent repeat too; it never equals another one
      if (why) return why;
      continue;
    }
    // A plain atom ("." included; "^", "$" and the like are atoms that repeat nothing).
    const q = quantifierAt(pattern, i + 1);
    const why = atom(c, q);
    if (why) return why;
    i += q.len;
  }
  return undefined;
}

const OPERATORS: Operator[] = ['eq', 'neq', 'in', 'nin', 'contains', 'ncontains', 'regex', 'gt', 'gte', 'lt', 'lte', 'semver_gte', 'semver_lt', 'is_set', 'is_not_set'];
const bad = (msg: string) => new BadRequestException(msg);

/** Validates FlagDefinition.groups / variants / payloads as stored in feature_flags. Throws 400. */
export function validateRules(filters: unknown, variants: unknown, payloads: unknown): void {
  if (filters !== undefined) {
    if (!Array.isArray(filters) || filters.length > MAX_GROUPS) throw bad(`filters must be an array of at most ${MAX_GROUPS} condition groups`);
    let total = 0;
    (filters as unknown[]).forEach((g, gi) => {
      if (!isObj(g) || !Array.isArray(g.conditions) || g.conditions.length > MAX_CONDITIONS_PER_GROUP) throw bad(`filters[${gi}].conditions must be an array of at most ${MAX_CONDITIONS_PER_GROUP} conditions`);
      total += g.conditions.length;
      if (total > MAX_CONDITIONS_PER_FLAG) throw bad(`a flag holds at most ${MAX_CONDITIONS_PER_FLAG} conditions in total`);
      for (const [k, v] of Object.entries(g)) {
        if (k === 'rollout_percent' && !(typeof v === 'number' && v >= 0 && v <= 100)) throw bad(`filters[${gi}].rollout_percent must be 0..100`);
        if (k === 'variant' && typeof v !== 'string') throw bad(`filters[${gi}].variant must be a string`);
        if (!['conditions', 'rollout_percent', 'variant'].includes(k)) throw bad(`filters[${gi}].${k} is not allowed`);
      }
      const vs = isVariants(variants) ? variants.map((x) => x.key) : [];
      if (g.variant !== undefined && !vs.includes(g.variant as string)) throw bad(`filters[${gi}].variant is not a declared variant`);
      g.conditions.forEach((c: unknown, ci: number) => {
        const where = `filters[${gi}].conditions[${ci}]`;
        if (!isObj(c) || typeof c.property !== 'string' || !c.property || c.property.length > 100) throw bad(`${where}.property is required`);
        if (!OPERATORS.includes(c.operator as Operator)) throw bad(`${where}.operator must be one of ${OPERATORS.join(', ')}`);
        if (c.operator === 'regex') {
          if (typeof c.value !== 'string') throw bad(`${where}.value must be a regex string`);
          const problem = regexProblem(c.value);
          if (problem) throw bad(`${where}: unsafe regex (${problem})`);
        }
        if (JSON.stringify(c.value ?? null).length > 20_000) throw bad(`${where}.value is too large`);
        const items: unknown[] = Array.isArray(c.value) ? c.value : [c.value];
        if (items.length > MAX_LIST_VALUES) throw bad(`${where}.value holds more than ${MAX_LIST_VALUES} values`);
        for (const x of items) {
          if (x !== null && x !== undefined && !['string', 'number', 'boolean'].includes(typeof x)) throw bad(`${where}.value must hold strings, numbers or booleans`);
          if (typeof x === 'string' && x.length > MAX_VALUE_LENGTH) throw bad(`${where}.value: each value is at most ${MAX_VALUE_LENGTH} characters`);
        }
      });
    });
  }
  if (variants !== undefined && variants !== null) {
    if (!isVariants(variants) || !variants.length || variants.length > 20) throw bad('variants must be [{ key, weight }] (1..20)');
    if (new Set(variants.map((v) => v.key)).size !== variants.length) throw bad('variant keys must be unique');
    if (Math.abs(variants.reduce((a, v) => a + v.weight, 0) - 100) > 0.001) throw bad('variant weights must sum to 100');
  }
  if (payloads !== undefined && payloads !== null) {
    if (!isObj(payloads) || JSON.stringify(payloads).length > 100_000) throw bad('payloads must be an object (max 100 KB)');
    const keys = isVariants(variants) ? variants.map((v) => v.key) : [];
    for (const k of Object.keys(payloads)) if (k !== 'true' && !keys.includes(k)) throw bad(`payloads.${k}: not a declared variant`);
  }
}

function isVariants(v: unknown): v is { key: string; weight: number }[] {
  return Array.isArray(v) && v.every((x) => isObj(x) && typeof x.key === 'string' && x.key.length > 0 && x.key.length <= 100 && typeof x.weight === 'number' && x.weight >= 0 && x.weight <= 100);
}

/**
 * FR-FLG-13: a dependent flag is active only while the flag it depends on is (transitively); cycles and unknown
 * keys make it inactive. Returns the effective `active` by flag key.
 */
export function effectiveActive(flags: { key: string; active: boolean; dependsOn?: string | null }[]): Map<string, boolean> {
  const byKey = new Map(flags.map((f) => [f.key, f]));
  const memo = new Map<string, boolean>();
  const resolve = (key: string, seen: Set<string>): boolean => {
    const known = memo.get(key);
    if (known !== undefined) return known;
    const f = byKey.get(key);
    let v = false;
    if (f && !seen.has(key)) {
      seen.add(key);
      v = f.active && (!f.dependsOn || resolve(f.dependsOn, seen));
    }
    memo.set(key, v);
    return v;
  };
  for (const f of flags) resolve(f.key, new Set());
  return memo;
}

/** feature_flags row → wire definition. `active` = effective state (dependent flags, see effectiveActive). */
export function toFlagDefinition(
  r: Pick<FeatureFlag, 'key' | 'active' | 'rolloutPercent' | 'filters' | 'variants' | 'payloads' | 'serverOnly'>, active = r.active,
): FlagDefinition {
  return {
    key: r.key, active, rollout_percent: r.rolloutPercent, groups: Array.isArray(r.filters) ? (r.filters as unknown as FlagDefinition['groups']) : [],
    ...(r.variants ? { variants: r.variants as FlagDefinition['variants'] } : {}),
    ...(r.payloads ? { payloads: r.payloads as FlagDefinition['payloads'] } : {}),
    ...(r.serverOnly ? { server_only: true } : {}),
  };
}
