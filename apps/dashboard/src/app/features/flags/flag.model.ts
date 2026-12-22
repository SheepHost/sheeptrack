// Pure helpers behind the flag editor: rules <-> form, validation, reach preview, history diff.
import type { Role } from '../../core/models';
import { parseDecimal } from '../../core/forms';
import type { FlagRow, FlagSnapshot, FlagVariant, FlagWrite, RuleCondition, RuleGroup } from '../../core/api-product';

/** Operators of packages/protocol/src/flags.ts. */
export const OPERATORS = ['eq', 'neq', 'in', 'nin', 'contains', 'ncontains', 'regex', 'gt', 'gte', 'lt', 'lte', 'semver_gte', 'semver_lt', 'is_set', 'is_not_set'] as const;
export const NO_VALUE = new Set(['is_set', 'is_not_set']);
export const LIST_OPS = new Set(['in', 'nin']);
export const NUMERIC_OPS = new Set(['gt', 'gte', 'lt', 'lte']);
export const COHORT_PROP = '$cohort';
export const KEY_RE = /^[A-Za-z0-9_.:-]{1,100}$/;

export interface CondForm { property: string; operator: string; value: string }
export interface GroupForm { conditions: CondForm[]; rollout: string; variant: string }
export interface PayloadForm { key: string; json: string }
export interface FlagForm {
  key: string; environment: 'prod' | 'dev'; name: string; description: string; active: boolean; rollout: number;
  groups: GroupForm[]; /** Weights as typed. */ variants: { key: string; weight: string }[]; payloads: PayloadForm[];
  scheduleOn: string; scheduleOff: string; dependsOn: string;
}
/** Field errors keyed by path: `key`, `rollout`, `variants`, `groups.0.rollout`, `groups.0.conditions.1`, `payloads.2`, `scheduleOn`... */
export type FormErrors = Record<string, string>;

export const emptyForm = (environment: 'prod' | 'dev' = 'dev'): FlagForm => ({
  key: '', environment, name: '', description: '', active: false, rollout: 100, groups: [], variants: [], payloads: [], scheduleOn: '', scheduleOff: '', dependsOn: '',
});

// ---- value <-> text ----
export const valueText = (c: RuleCondition): string =>
  c.value === undefined || c.value === null ? '' : Array.isArray(c.value) ? c.value.join(', ') : String(c.value);

export function parseValue(op: string, text: string): { value?: unknown; error?: string } {
  if (NO_VALUE.has(op)) return {};
  const t = text.trim();
  if (LIST_OPS.has(op)) {
    const list = t.split(',').map((s) => s.trim()).filter(Boolean);
    return list.length ? { value: list } : { error: 'required' };
  }
  if (!t) return { error: 'required' };
  if (NUMERIC_OPS.has(op)) return Number.isFinite(Number(t)) ? { value: Number(t) } : { error: 'number' };
  if (op === 'regex') {
    if (t.length > 200) return { error: 'regexLong' };
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- syntax check only (never executed), length capped at 200 above
    try { new RegExp(t); } catch { return { error: 'regexSyntax' }; }
  }
  return { value: t };
}

// ---- local date-time <-> ISO ----
export const toLocalInput = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** An unparseable value (a browser that lets a half-typed date through) is no date: null, not a RangeError. */
export const fromLocalInput = (s: string): string | null => { const d = s ? new Date(s) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

// ---- row <-> form ----
export function rowToForm(r: FlagRow | FlagSnapshot & { key?: string; environment?: 'prod' | 'dev' }): FlagForm {
  return {
    key: r.key ?? '', environment: r.environment ?? 'prod', name: r.name, description: r.description, active: r.active, rollout: r.rolloutPercent,
    groups: (r.filters ?? []).map((g) => ({
      conditions: g.conditions.map((c) => ({ property: c.property, operator: c.operator, value: valueText(c) })),
      rollout: g.rollout_percent === undefined ? '' : String(g.rollout_percent), variant: g.variant ?? '',
    })),
    variants: (r.variants ?? []).map((v) => ({ ...v, weight: String(v.weight) })),
    payloads: Object.entries(r.payloads ?? {}).map(([key, v]) => ({ key, json: JSON.stringify(v, null, 2) })),
    scheduleOn: toLocalInput(r.scheduleOn), scheduleOff: toLocalInput(r.scheduleOff), dependsOn: r.dependsOn ?? '',
  };
}

export function formToWrite(f: FlagForm): { write: FlagWrite; errors: FormErrors } {
  const errors: FormErrors = {};
  if (!KEY_RE.test(f.key)) errors['key'] = 'key';
  if (!(f.rollout >= 0 && f.rollout <= 100)) errors['rollout'] = 'range';

  const filters: RuleGroup[] = f.groups.map((g, gi) => {
    const out: RuleGroup = { conditions: [] };
    g.conditions.forEach((c, ci) => {
      if (!c.property.trim()) errors[`groups.${gi}.conditions.${ci}`] = 'property';
      const p = parseValue(c.operator, c.value);
      if (p.error) errors[`groups.${gi}.conditions.${ci}`] = p.error;
      out.conditions.push({ property: c.property.trim(), operator: c.operator, ...(p.value !== undefined ? { value: p.value } : {}) });
    });
    if (g.rollout.trim() !== '') {
      const n = parseDecimal(g.rollout);
      if (!(n >= 0 && n <= 100)) errors[`groups.${gi}.rollout`] = 'range';
      else out.rollout_percent = n;
    }
    if (g.variant) out.variant = g.variant;
    return out;
  });

  const variants: FlagVariant[] | null = f.variants.length ? f.variants.map((v) => ({ key: v.key.trim(), weight: parseDecimal(v.weight) })) : null;
  if (variants) {
    if (variants.some((v) => !v.key) || new Set(variants.map((v) => v.key)).size !== variants.length) errors['variants'] = 'keys';
    // Each weight in 0..100 (NaN fails the test too): 150 and -50 sum to 100, which the server then refuses with a technical message.
    else if (variants.some((v) => !(v.weight >= 0 && v.weight <= 100))) errors['variants'] = 'weight';
    else if (Math.abs(variants.reduce((a, v) => a + v.weight, 0) - 100) > 0.001) errors['variants'] = 'sum';
  }

  const payloads: Record<string, unknown> = {};
  const payloadKeys = new Set<string>();
  f.payloads.forEach((p, i) => {
    const key = p.key.trim();
    // An empty or repeated key would silently overwrite the previous payload (two "Add payload" clicks give two rows with the same key).
    // `__proto__` is refused too: assigned on a plain object it would set the prototype instead of adding a payload.
    if (!key || key === '__proto__' || payloadKeys.has(key)) { errors[`payloads.${i}`] = 'payloadKey'; return; }
    payloadKeys.add(key);
    try { payloads[key] = JSON.parse(p.json || 'null'); } catch { errors[`payloads.${i}`] = 'json'; }
  });

  if (f.scheduleOn && f.scheduleOff && f.scheduleOn === f.scheduleOff) errors['scheduleOff'] = 'same';
  const write: FlagWrite = {
    name: f.name, description: f.description, active: f.active, filters, rolloutPercent: f.rollout, variants,
    payloads: Object.keys(payloads).length ? payloads : null,
    scheduleOn: fromLocalInput(f.scheduleOn), scheduleOff: fromLocalInput(f.scheduleOff), dependsOn: f.dependsOn || null,
  };
  return { write, errors };
}

/** Maps a server 400 message (`filters[0].conditions[1]: unsafe regex ...`) to the form field it concerns. */
export function serverErrorField(message: string): { path: string; text: string } {
  const m = /^filters\[(\d+)\]\.conditions\[(\d+)\]/.exec(message);
  if (m) return { path: `groups.${m[1]}.conditions.${m[2]}`, text: message.replace(/^filters\[\d+\]\.conditions\[\d+\]\.?:?\s*/, '') };
  const g = /^filters\[(\d+)\]\.(\w+)/.exec(message);
  if (g) return { path: `groups.${g[1]}.${g[2] === 'rollout_percent' ? 'rollout' : g[2]}`, text: message };
  if (/(?:^variants)|(?:variant weights)|(?:variant keys)/.test(message)) return { path: 'variants', text: message };
  const p = /^payloads\.(\S+?):/.exec(message);
  if (p) return { path: 'payloads', text: message };
  if (/depend/i.test(message)) return { path: 'dependsOn', text: message };
  if (/schedule/i.test(message)) return { path: 'scheduleOff', text: message };
  if (/^key /.test(message)) return { path: 'key', text: message };
  return { path: '', text: message };
}

// ---- reach preview (client-side estimate, complements POST /evaluate) ----
export interface Reach { label: string; percent: number; variants: { key: string; percent: number }[] }
/** Share of users reached by each group in order: the first matching group decides, so a group only sees what earlier ones leave (unknowable) -> shown per group as upper bound. */
export function reachPreview(f: Pick<FlagForm, 'rollout' | 'groups' | 'variants'>): Reach[] {
  const split = (pct: number, forced: string) => (f.variants.length
    ? f.variants.map((v) => ({ key: v.key, percent: round(forced ? (forced === v.key ? pct : 0) : (pct * (parseDecimal(v.weight) || 0)) / 100) }))
    : []);
  const groups = f.groups.length ? f.groups : [{ conditions: [], rollout: '', variant: '' }];
  return groups.map((g, i) => {
    const pct = g.rollout.trim() === '' ? f.rollout : parseDecimal(g.rollout) || 0;
    return { label: String(i), percent: round(pct), variants: split(pct, g.variant) };
  });
}
const round = (n: number) => Math.round(n * 100) / 100;

// ---- history diff ----
export interface DiffLine { field: string; before: string; after: string }
const show = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const FIELDS: (keyof FlagSnapshot)[] = ['name', 'description', 'active', 'rolloutPercent', 'filters', 'variants', 'payloads', 'scheduleOn', 'scheduleOff', 'dependsOn', 'serverOnly'];
/** `text` writes a value for the reader. The creation (no `before`) lists only the fields that were given a value. */
export function diffSnapshots(before: FlagSnapshot | null, after: FlagSnapshot | null, text: (field: string, v: unknown) => string = (_, v) => show(v)): DiffLine[] {
  const line = (k: string, v: unknown) => (v === null || v === undefined || v === '' ? '' : text(k, v));
  return FIELDS.filter((k) => show(before?.[k]) !== show(after?.[k])).map((k) => ({ field: k, before: line(k, before?.[k]), after: line(k, after?.[k]) }))
    .filter((d) => before || d.after);
}

export interface Words { t: (key: string, p?: Record<string, string | number>) => string; date: (iso: string) => string; number: (n: number) => string; pctSign: () => string }
/** A field of a flag as the editor names it: "actif", "50 %", "Groupe 1 : country est parmi FR, ES". Anything of an unexpected shape stays JSON. */
export function fieldText(field: string, v: unknown, w: Words, cohorts: { id: string; name: string }[] = []): string {
  const pct = (n: number) => `${w.number(n)}${w.pctSign()}`;
  if (field === 'active') return w.t(v ? 'flags.on' : 'flags.off');
  if (typeof v === 'boolean') return w.t(v ? 'flags.yes' : 'flags.no');
  if (field === 'rolloutPercent' && typeof v === 'number') return pct(v);
  if ((field === 'scheduleOn' || field === 'scheduleOff') && typeof v === 'string') return w.date(v);
  if (field === 'variants' && Array.isArray(v)) return (v as FlagVariant[]).map((x) => `${x.key} ${pct(x.weight)}`).join(', ');
  if (field === 'filters' && Array.isArray(v)) return (v as RuleGroup[]).map((g, i) => {
    const conds = (g.conditions ?? []).map((c) => {
      const value = c.property === COHORT_PROP ? [c.value].flat().map((id) => cohorts.find((x) => x.id === id)?.name ?? String(id)).join(', ') : valueText(c);
      return `${c.property === COHORT_PROP ? w.t('flags.cohort') : c.property} ${w.t('flags.op.' + c.operator)} ${value}`.trim();
    });
    const rest = [g.rollout_percent === undefined ? '' : `${w.t('flags.rollout')} ${pct(g.rollout_percent)}`, g.variant ? `${w.t('flags.forceVariant')} ${g.variant}` : ''];
    return `${w.t('flags.group', { n: i + 1 })}${w.t('flags.colon')}${[conds.join(` ${w.t('flags.and')} `) || w.t('flags.everyone'), ...rest].filter(Boolean).join(' · ')}`;
  }).join('\n');
  return show(v);
}

/** FR-FLG-09: dev flags need member, production flags owner/admin. */
export const canWriteFlag = (role: Role | undefined, env: 'prod' | 'dev'): boolean =>
  role === 'owner' || role === 'admin' || (env === 'dev' && role === 'member');

/**
 * What the 409 of a flag delete says is still using the flag: the keys of the flags that depend on it and the names of its running
 * experiments. Null when the body is not that answer (any other conflict).
 */
export function inUseDetails(body: unknown): { flags: string[]; experiments: string[] } | null {
  if (typeof body !== 'object' || body === null || (body as { code?: unknown }).code !== 'flag_in_use') return null;
  const names = (v: unknown, k: string): string[] => (Array.isArray(v) ? v.map((x) => (x as Record<string, unknown> | null)?.[k]).filter((s): s is string => typeof s === 'string') : []);
  const b = body as { dependentFlags?: unknown; runningExperiments?: unknown };
  return { flags: names(b.dependentFlags, 'key'), experiments: names(b.runningExperiments, 'name') };
}
