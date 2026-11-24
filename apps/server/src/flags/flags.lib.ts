// Pure flag helpers (unit-tested in flags.lib.test.ts): regex safety, definition validation, dependent flags.
import { BadRequestException } from '@nestjs/common';
import type { FlagDefinition, Operator } from '@sheeptrack/protocol';
import type { FeatureFlag } from '../generated/prisma/client.js';
import { isObject as isObj } from '../ingest/ingest.lib.js';

export const MAX_REGEX_LENGTH = 200;

/**
 * Anti-ReDoS check run when a flag is saved (matchCondition only truncates the input, it cannot make a bad pattern safe).
 * Refuses: length > 200, invalid syntax, backreferences, and a repeated group that itself contains an unbounded repeat
 * ("(a+)+", "(a*)*", "(a|b+){2,}", "(.*)*") and a repeated group that contains an alternation ("(a|a)+", "(a|ab)*"): the
 * branches may overlap and the match time then grows exponentially. Not a full ReDoS prover.
 * shortcut: heuristic scanner instead of a regex-AST analysis; upgrade if admins start writing exotic patterns.
 */
export function regexProblem(pattern: string): string | undefined {
  if (pattern.length > MAX_REGEX_LENGTH) return `longer than ${MAX_REGEX_LENGTH} characters`;
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- syntax check only (never executed), length capped just above; nested-quantifier scan follows
  try { new RegExp(pattern); } catch { return 'invalid syntax'; }
  if (/\\(?:[1-9]|k<)/.test(pattern.replace(/\\\\/g, ''))) return 'backreferences are not allowed';
  // Stack of groups: does the group contain a repeat? Each repeat marks all enclosing groups.
  const stack: boolean[] = [];
  const alts: boolean[] = []; // same stack: does the group contain a top-level "|"?
  let inClass = false;
  const repeatAt = (i: number): 'none' | 'optional' | 'repeat' => {
    const c = pattern[i];
    if (c === '*' || c === '+') return 'repeat';
    if (c === '{' && /^\{\d+(,\d*)?\}/.test(pattern.slice(i))) return /^\{\d+\}/.test(pattern.slice(i)) ? 'optional' : 'repeat';
    if (c === '?') return 'optional';
    return 'none';
  };
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') { i++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push(false); alts.push(false); continue; }
    if (c === '|' && alts.length) { alts[alts.length - 1] = true; continue; }
    if (c === ')') {
      const innerRepeat = stack.pop() ?? false;
      const innerAlt = alts.pop() ?? false;
      if (innerAlt && repeatAt(i + 1) === 'repeat') return 'repeated alternation groups are not allowed';
      if (innerRepeat && repeatAt(i + 1) === 'repeat') return 'nested quantifiers are not allowed';
      if (innerRepeat && stack.length) stack[stack.length - 1] = true;
      continue;
    }
    if (repeatAt(i) === 'repeat') for (let k = 0; k < stack.length; k++) stack[k] = true;
  }
  return undefined;
}

const OPERATORS: Operator[] = ['eq', 'neq', 'in', 'nin', 'contains', 'ncontains', 'regex', 'gt', 'gte', 'lt', 'lte', 'semver_gte', 'semver_lt', 'is_set', 'is_not_set'];
const bad = (msg: string) => new BadRequestException(msg);

/** Validates FlagDefinition.groups / variants / payloads as stored in feature_flags. Throws 400. */
export function validateRules(filters: unknown, variants: unknown, payloads: unknown): void {
  if (filters !== undefined) {
    if (!Array.isArray(filters) || filters.length > 20) throw bad('filters must be an array of at most 20 condition groups');
    (filters as unknown[]).forEach((g, gi) => {
      if (!isObj(g) || !Array.isArray(g.conditions) || g.conditions.length > 50) throw bad(`filters[${gi}].conditions must be an array`);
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
