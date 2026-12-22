import { CohortDefinition, CohortRule, PropFilter, PropOp } from '../../core/api-analytics';

export type CountOp = 'gte' | 'gt' | 'eq' | 'lte' | 'lt';
export interface EventRuleDraft { event: string; countOp: CountOp; count: number; days: number; /** filters set through the API: shown, kept, not edited here */ properties?: PropFilter[] }
export interface RulesDraft { match: 'all' | 'any'; person: PropFilter[]; events: EventRuleDraft[] }
export const emptyRules = (): RulesDraft => ({ match: 'all', person: [], events: [{ event: '', countOp: 'gte', count: 1, days: 30 }] });

/** A whole number from 1 to `max`, the only values the server takes. */
export const whole = (v: number, max: number): number => Math.min(max, Math.max(1, Math.round(v) || 1));

/** The first person rule whose operator still needs its value (a number to compare with, for >, >=, < and <=), or null: the server refuses it. */
export const ruleWithoutValue = (d: RulesDraft): string | null => d.person.find(({ key, op, value }) => {
  if (!key.trim() || op === 'set' || op === 'not_set') return false;
  if (Array.isArray(value) ? !value.length : value == null || String(value).trim() === '') return true;
  return ['gt', 'gte', 'lt', 'lte'].includes(op) && !Number.isFinite(Number(value));
})?.key.trim() ?? null;

/** Draft -> server definition; incomplete rows (no key / no event) are dropped. null when nothing is left (server requires a definition). */
export function toDefinition(d: RulesDraft): CohortDefinition | null {
  const rules: CohortRule[] = [
    ...d.person.filter((p) => p.key.trim()).map((p): CohortRule => ({ type: 'person', key: p.key.trim(), op: p.op, ...(p.value !== undefined && p.value !== '' ? { value: p.value } : {}) })),
    ...d.events.filter((e) => e.event.trim()).map((e): CohortRule => ({ type: 'event', event: e.event.trim(), countOp: e.countOp, count: whole(e.count, 1_000_000), days: whole(e.days, 400), ...(e.properties?.length ? { properties: e.properties } : {}) })),
  ];
  return rules.length ? { match: d.match, rules } : null;
}

/** Server rules store the event comparison in `op` (create) or `countOp`; accept both. A static cohort's definition is `{}`: no rules. */
export function fromDefinition(def: CohortDefinition | null): RulesDraft {
  if (!def?.rules) return emptyRules();
  const person = def.rules.filter((r) => r.type === 'person').map((r): PropFilter => ({ key: r.key ?? '', op: (r.op ?? 'eq') as PropOp, value: r.value }));
  const events = def.rules.filter((r) => r.type === 'event').map((r): EventRuleDraft => ({ event: r.event ?? '', countOp: (r.countOp ?? r.op ?? 'gte') as CountOp, count: r.count ?? 1, days: r.days ?? 30, ...(r.properties?.length ? { properties: r.properties } : {}) }));
  return { match: def.match, person, events };
}

/** First CSV field of a line: quoted (may hold , ; and "" quotes) or up to the first comma / semicolon (Excel FR exports `;`). */
function firstField(line: string): string {
  const s = line.trimStart();
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] !== '"') out += s[i];
      else if (s[i + 1] === '"') { out += '"'; i++; } else break;
    }
    return out;
  }
  return s.split(/[,;]/)[0].trim();
}

/** One id per line (first column when there are several, comma or semicolon separated); an optional "distinct_id" header is ignored; de-duplicated.
 *  The leading apostrophe the export puts before = + - @ (so spreadsheets do not run the cell as a formula) is removed again. */
export function parseCsvIds(text: string): string[] {
  const ids = text.split(/\r?\n/).map((l) => firstField(l)).map((s) => (/^'[=+\-@\t]/.test(s) ? s.slice(1) : s)).filter(Boolean);
  if (ids[0]?.toLowerCase() === 'distinct_id') ids.shift();
  return [...new Set(ids)];
}
