import { parseFilter, type EqClause } from './scim-filter.js';
import { ScimError } from './scim-protocol.js';

export type Doc = Record<string, unknown>;
export interface PatchOp { op: 'add' | 'replace' | 'remove'; path?: string; value?: unknown }

const MAX_OPS = 1000;
const CORE_PREFIX = /^urn:ietf:params:scim:schemas:core:2\.0:(user|group):/i;

/**
 * Reads a PatchOp body (RFC 7644 §3.5.2). `op` is matched in any case: Okta sends "replace", Entra "Replace" and "Add".
 */
export function readOps(body: unknown): PatchOp[] {
  const b = (body ?? {}) as { Operations?: unknown; operations?: unknown };
  const raw = b.Operations ?? b.operations;
  if (!Array.isArray(raw) || !raw.length) throw new ScimError(400, 'A PATCH request needs a non-empty "Operations" array', 'invalidSyntax');
  if (raw.length > MAX_OPS) throw new ScimError(400, `At most ${MAX_OPS} operations per request`, 'tooMany');
  return raw.map((o: unknown) => {
    const x = (o ?? {}) as { op?: unknown; path?: unknown; value?: unknown };
    const op = typeof x.op === 'string' ? x.op.toLowerCase() : '';
    if (op !== 'add' && op !== 'replace' && op !== 'remove') throw new ScimError(400, `Unknown operation "${String(x.op)}": use add, replace or remove`, 'invalidSyntax');
    if (x.path !== undefined && (typeof x.path !== 'string' || !x.path.trim())) throw new ScimError(400, '"path" must be a non-empty string', 'invalidPath');
    return { op, path: typeof x.path === 'string' ? x.path.trim() : undefined, value: withoutUnsafeKeys(x.value) };
  });
}

/** Names that would reach an object's prototype when used as a key (`__proto__.x` would write to Object.prototype). */
const UNSAFE = /^(__proto__|constructor|prototype)$/i;

/** A deep copy of a JSON value without the keys UNSAFE names (JSON.parse keeps `"__proto__"` as an own key). */
export function withoutUnsafeKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutUnsafeKeys);
  if (!v || typeof v !== 'object') return v;
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) if (!UNSAFE.test(k)) out[k] = withoutUnsafeKeys(x);
  return out;
}

interface ParsedPath { container?: string; attr: string; filter?: EqClause[]; sub?: string }

/** `attr`, `attr.sub`, `attr[filter]`, `attr[filter].sub`, each optionally behind a schema URN (`urn:…:enterprise:2.0:User:department`). */
export function parsePath(path: string): ParsedPath {
  let rest = path.replace(CORE_PREFIX, '');
  let container: string | undefined;
  if (/^urn:/i.test(rest)) {
    const bracket = rest.indexOf('[');
    const head = bracket >= 0 ? rest.slice(0, bracket) : rest;
    const cut = head.lastIndexOf(':');
    if (cut <= 0) throw badPath(path);
    container = rest.slice(0, cut);
    rest = rest.slice(cut + 1);
  }
  const m = /^([A-Za-z_$][\w$-]*)(?:\[(.+)\])?(?:\.([A-Za-z_$][\w$-]*))?$/.exec(rest);
  if (!m) throw badPath(path);
  const filter = m[2] ? parseFilter(m[2]) : undefined;
  const names = [m[1], m[3], ...(container ?? '').split(':'), ...(filter ?? []).map((c) => c.path)];
  if (names.some((n) => n !== undefined && UNSAFE.test(n))) throw badPath(path);
  return { container, attr: m[1], filter, sub: m[3] };
}

const badPath = (p: string) => new ScimError(400, `Unsupported path "${p}"`, 'invalidPath');

/** The key of `obj` that matches `name` case-insensitively (attribute names are case-insensitive, RFC 7643 §2.1), else `name`. */
export function keyOf(obj: Doc, name: string): string {
  const lower = name.toLowerCase();
  return Object.keys(obj).find((k) => k.toLowerCase() === lower) ?? name;
}

/** The own value at `k` only: never one inherited from the prototype. */
const own = (obj: Doc, k: string): unknown => (Object.hasOwn(obj, k) ? obj[k] : undefined);

const isObj = (v: unknown): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b);
const matches = (el: unknown, filter: EqClause[]) => isObj(el) && filter.every((c) => same(el[keyOf(el, c.path)], c.value));
/** Two values of a multi-valued attribute are the same entry when their `value` is the same (members, emails), else when equal. */
const sameEntry = (a: unknown, b: unknown) => (isObj(a) && isObj(b) && a[keyOf(a, 'value')] !== undefined ? same(a[keyOf(a, 'value')], b[keyOf(b, 'value')]) : JSON.stringify(a) === JSON.stringify(b));

/**
 * Applies PATCH operations to a copy of a resource and returns it. Covers what Okta and Entra ID send:
 *  - a path-less add/replace with a value object (Okta `{"active": false}`; keys may themselves be paths, Entra `"name.givenName"`);
 *  - `active`, `userName`, `name.familyName`, `emails[type eq "work"].value` (created when no entry matches, as Entra expects);
 *  - `members` add (value array), remove by filter (`members[value eq "id"]`, Okta) or by value array (Entra), and replace;
 *  - extension attributes behind their schema URN.
 * `id`, `meta` and `schemas` in a value are ignored, as RFC 7644 lets a server do for read-only attributes.
 */
export function applyPatch(doc: Doc, ops: PatchOp[]): Doc {
  const out = structuredClone(doc);
  for (const o of ops) {
    if (o.path) { applyAt(out, o.op, parsePath(o.path), o.value); continue; }
    if (o.op === 'remove') throw new ScimError(400, 'A remove operation needs a "path"', 'noTarget');
    if (!isObj(o.value)) throw new ScimError(400, `A ${o.op} operation without "path" needs an object value`, 'invalidValue');
    for (const [k, v] of Object.entries(o.value)) {
      if (/^(id|meta|schemas)$/i.test(k)) continue;
      if (/^urn:[^[\]]*:(user|group)$/i.test(k) && isObj(v)) {
        // A whole schema object (the core one, or an extension such as the enterprise User): its sub-attributes one by one, so the
        // ones already stored stay.
        const core = CORE_PREFIX.test(k + ':');
        const key = keyOf(out, k);
        const prev = own(out, key);
        const box = core ? out : isObj(prev) ? prev : (out[key] = {} as Doc);
        for (const [sk, sv] of Object.entries(v)) applyAt(box, o.op, parsePath(sk), sv);
        continue;
      }
      applyAt(out, o.op, parsePath(k), v);
    }
  }
  return out;
}

function applyAt(root: Doc, op: PatchOp['op'], p: ParsedPath, value: unknown): void {
  if (/^(id|meta|schemas)$/i.test(p.attr) && !p.container) return;
  let box = root;
  if (p.container) {
    const ck = keyOf(root, p.container);
    const c = own(root, ck);
    if (isObj(c)) box = c;
    else { if (op === 'remove') return; box = root[ck] = {} as Doc; }
  }
  const k = keyOf(box, p.attr);
  const cur = own(box, k);

  if (op === 'remove') {
    if (p.filter) {
      if (!Array.isArray(cur)) return;
      if (p.sub) { for (const el of cur) if (matches(el, p.filter)) delete (el as Doc)[keyOf(el as Doc, p.sub)]; return; }
      box[k] = cur.filter((el) => !matches(el, p.filter!));
      return;
    }
    if (p.sub) {
      for (const el of Array.isArray(cur) ? cur : [cur]) if (isObj(el)) delete el[keyOf(el, p.sub)];
      return;
    }
    // Entra removes members with a value array instead of a filter: only those entries go.
    if (Array.isArray(cur) && value !== undefined && value !== null) {
      const drop = Array.isArray(value) ? value : [value];
      box[k] = cur.filter((el) => !drop.some((d) => sameEntry(el, d)));
      return;
    }
    delete box[k];
    return;
  }

  if (p.filter) {
    const list = Array.isArray(cur) ? cur : [];
    const hits = list.filter((el) => matches(el, p.filter!));
    if (!hits.length) {
      // No entry yet (Entra replaces emails[type eq "work"].value on a user created without one): create it from the filter.
      const el: Doc = Object.fromEntries(p.filter.map((c) => [c.path, c.value]));
      if (p.sub) el[p.sub] = value; else if (isObj(value)) Object.assign(el, value);
      box[k] = [...list, el];
      return;
    }
    for (const el of hits) {
      if (p.sub) (el as Doc)[keyOf(el as Doc, p.sub)] = value;
      else if (isObj(value)) Object.assign(el as Doc, value);
    }
    return;
  }

  if (p.sub) {
    if (Array.isArray(cur)) { for (const el of cur) if (isObj(el)) el[keyOf(el, p.sub)] = value; return; }
    const obj = isObj(cur) ? cur : (box[k] = {} as Doc) as Doc;
    obj[keyOf(obj, p.sub)] = value;
    return;
  }

  if (op === 'add' && (Array.isArray(cur) || Array.isArray(value))) {
    const list = Array.isArray(cur) ? [...cur] : cur === undefined || cur === null ? [] : [cur];
    for (const v of Array.isArray(value) ? value : [value]) if (!list.some((el) => sameEntry(el, v))) list.push(v);
    box[k] = list;
    return;
  }
  if (op === 'add' && isObj(cur) && isObj(value)) { Object.assign(cur, value); return; }
  box[k] = value;
}
