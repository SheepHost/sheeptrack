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
const matches = (el: unknown, filter: EqClause[]): el is Doc => isObj(el) && filter.every((c) => same(el[keyOf(el, c.path)], c.value));
/** `id`, `meta` and `schemas`: read-only, skipped when a value carries them. */
const READ_ONLY = /^(id|meta|schemas)$/i;
/** A path-less value key that names a whole schema object (`urn:…:core:2.0:User`, `urn:…:enterprise:2.0:User`). */
const SCHEMA_KEY = /^urn:[^[\]]*:(user|group)$/i;

/** The object stored at `obj[key]`, or a new empty one stored there when the value is not an object. */
function objectAt(obj: Doc, key: string): Doc {
  const prev = own(obj, key);
  if (isObj(prev)) return prev;
  const fresh: Doc = {};
  obj[key] = fresh;
  return fresh;
}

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
  for (const o of ops) applyOp(out, o);
  return out;
}

function applyOp(out: Doc, o: PatchOp): void {
  if (o.path) {
    applyAt(out, o.op, parsePath(o.path), o.value);
    return;
  }
  if (o.op === 'remove') throw new ScimError(400, 'A remove operation needs a "path"', 'noTarget');
  if (!isObj(o.value)) throw new ScimError(400, `A ${o.op} operation without "path" needs an object value`, 'invalidValue');
  for (const [k, v] of Object.entries(o.value)) applyPathless(out, o.op, k, v);
}

/** One key of a path-less add/replace value. */
function applyPathless(out: Doc, op: PatchOp['op'], k: string, v: unknown): void {
  if (READ_ONLY.test(k)) return;
  if (SCHEMA_KEY.test(k) && isObj(v)) {
    // A whole schema object (the core one, or an extension such as the enterprise User): its sub-attributes one by one, so the
    // ones already stored stay.
    const box = CORE_PREFIX.test(k + ':') ? out : objectAt(out, keyOf(out, k));
    for (const [sk, sv] of Object.entries(v)) applyAt(box, op, parsePath(sk), sv);
    return;
  }
  applyAt(out, op, parsePath(k), v);
}

function applyAt(root: Doc, op: PatchOp['op'], p: ParsedPath, value: unknown): void {
  if (READ_ONLY.test(p.attr) && !p.container) return;
  const box = containerOf(root, op, p.container);
  if (!box) return;
  const k = keyOf(box, p.attr);
  const cur = own(box, k);
  if (op === 'remove') removeAt(box, k, cur, p, value);
  else if (p.filter) setFiltered(box, k, cur, p.filter, p.sub, value);
  else if (p.sub) setSub(box, k, cur, p.sub, value);
  else setValue(box, k, cur, op, value);
}

/** The object a path writes into: the resource itself, or its extension object (created, except for a remove: nothing to remove then). */
function containerOf(root: Doc, op: PatchOp['op'], container: string | undefined): Doc | undefined {
  if (!container) return root;
  const ck = keyOf(root, container);
  const c = own(root, ck);
  if (isObj(c)) return c;
  if (op === 'remove') return undefined;
  return objectAt(root, ck);
}

function removeAt(box: Doc, k: string, cur: unknown, p: ParsedPath, value: unknown): void {
  if (p.filter) {
    removeFiltered(box, k, cur, p.filter, p.sub);
    return;
  }
  if (p.sub) {
    for (const el of Array.isArray(cur) ? cur : [cur]) {
      if (isObj(el)) delete el[keyOf(el, p.sub)];
    }
    return;
  }
  // Entra removes members with a value array instead of a filter: only those entries go.
  if (Array.isArray(cur) && value !== undefined && value !== null) {
    const drop = Array.isArray(value) ? value : [value];
    box[k] = cur.filter((el) => !drop.some((d) => sameEntry(el, d)));
    return;
  }
  delete box[k];
}

function removeFiltered(box: Doc, k: string, cur: unknown, filter: EqClause[], sub: string | undefined): void {
  if (!Array.isArray(cur)) return;
  if (!sub) {
    box[k] = cur.filter((el) => !matches(el, filter));
    return;
  }
  for (const el of cur) {
    if (matches(el, filter)) delete el[keyOf(el, sub)];
  }
}

function setFiltered(box: Doc, k: string, cur: unknown, filter: EqClause[], sub: string | undefined, value: unknown): void {
  const list: unknown[] = Array.isArray(cur) ? cur : [];
  const hits = list.filter((el): el is Doc => matches(el, filter));
  if (!hits.length) {
    // No entry yet (Entra replaces emails[type eq "work"].value on a user created without one): create it from the filter.
    const el: Doc = Object.fromEntries(filter.map((c) => [c.path, c.value]));
    if (sub) el[sub] = value;
    else if (isObj(value)) Object.assign(el, value);
    box[k] = [...list, el];
    return;
  }
  for (const el of hits) {
    if (sub) el[keyOf(el, sub)] = value;
    else if (isObj(value)) Object.assign(el, value);
  }
}

function setSub(box: Doc, k: string, cur: unknown, sub: string, value: unknown): void {
  if (Array.isArray(cur)) {
    for (const el of cur) {
      if (isObj(el)) el[keyOf(el, sub)] = value;
    }
    return;
  }
  const obj = objectAt(box, k);
  obj[keyOf(obj, sub)] = value;
}

function setValue(box: Doc, k: string, cur: unknown, op: PatchOp['op'], value: unknown): void {
  if (op === 'add' && (Array.isArray(cur) || Array.isArray(value))) {
    box[k] = withEntries(cur, value);
    return;
  }
  if (op === 'add' && isObj(cur) && isObj(value)) {
    Object.assign(cur, value);
    return;
  }
  box[k] = value;
}

/** `cur` as a list (a single value becomes one entry) with the entries of `value` it does not hold yet appended. */
function withEntries(cur: unknown, value: unknown): unknown[] {
  let list: unknown[];
  if (Array.isArray(cur)) list = [...cur];
  else if (cur === undefined || cur === null) list = [];
  else list = [cur];
  for (const v of Array.isArray(value) ? value : [value]) {
    if (!list.some((el) => sameEntry(el, v))) list.push(v);
  }
  return list;
}
