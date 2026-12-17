import { keyOf, withoutUnsafeKeys, type Doc } from './scim-patch.js';
import { SCHEMA, ScimError, primaryEmail, scimBool } from './scim-protocol.js';

/** Never stored: computed by the server (id, meta, groups) or secret (password: Okta always sends a random one). */
const NOT_STORED = new Set(['id', 'meta', 'schemas', 'password', 'groups']);
const COLUMNS = new Set(['username', 'externalid', 'active']);
const MAX_ATTRIBUTES_BYTES = 32_768;
const MAX_TEXT = 256;

export interface UserFields { userName: string; externalId: string | null; active: boolean; email: string | null; attributes: Doc }

const text = (v: unknown, attr: string, required: boolean): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new ScimError(400, `${attr} is required`, 'invalidValue');
    return null;
  }
  if (typeof v !== 'string') throw new ScimError(400, `${attr} must be a string`, 'invalidValue');
  const s = v.trim();
  if (required && !s) throw new ScimError(400, `${attr} is required`, 'invalidValue');
  if (s.length > MAX_TEXT) throw new ScimError(400, `${attr} is longer than ${MAX_TEXT} characters`, 'invalidValue');
  return s || null;
};

/** The parts of a User resource (POST/PUT body, or the result of a PATCH) this server keeps. */
export function userFields(doc: unknown): UserFields {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ScimError(400, 'The body must be a JSON object', 'invalidSyntax');
  const d = doc as Doc;
  const userName = text(d[keyOf(d, 'userName')], 'userName', true)!;
  const externalId = text(d[keyOf(d, 'externalId')], 'externalId', false);
  const rawActive = d[keyOf(d, 'active')];
  const active = rawActive === undefined || rawActive === null ? true : scimBool(rawActive, 'active');
  const attributes: Doc = {};
  for (const [k, v] of Object.entries(withoutUnsafeKeys(d) as Doc)) {
    const lower = k.toLowerCase();
    if (NOT_STORED.has(lower) || COLUMNS.has(lower) || v === undefined) continue;
    attributes[k] = v;
  }
  if (Buffer.byteLength(JSON.stringify(attributes)) > MAX_ATTRIBUTES_BYTES) throw new ScimError(400, 'The user has too many attributes', 'invalidValue');
  return { userName, externalId, active, email: primaryEmail(attributes[keyOf(attributes, 'emails')], userName), attributes };
}

/** The display name to give a new account: displayName, else name.formatted, else given + family name. */
export function displayNameOf(attributes: Doc): string | null {
  const dn = attributes[keyOf(attributes, 'displayName')];
  if (typeof dn === 'string' && dn.trim()) return dn.trim().slice(0, MAX_TEXT);
  const name = attributes[keyOf(attributes, 'name')];
  if (name && typeof name === 'object' && !Array.isArray(name)) {
    const n = name as Doc;
    const f = n[keyOf(n, 'formatted')];
    if (typeof f === 'string' && f.trim()) return f.trim().slice(0, MAX_TEXT);
    const parts = [n[keyOf(n, 'givenName')], n[keyOf(n, 'familyName')]].filter((x): x is string => typeof x === 'string' && !!x.trim());
    if (parts.length) return parts.join(' ').slice(0, MAX_TEXT);
  }
  return null;
}

export interface GroupFields { displayName: string; externalId: string | null; members: string[] | null }

/** The parts of a Group resource this server keeps. `members` is null when the body has none (a PATCH leaves them; a PUT empties them). */
export function groupFields(doc: unknown): GroupFields {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ScimError(400, 'The body must be a JSON object', 'invalidSyntax');
  const d = doc as Doc;
  const raw = d[keyOf(d, 'members')];
  let members: string[] | null = null;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) throw new ScimError(400, 'members must be an array', 'invalidValue');
    members = [...new Set(raw.map((m) => (m && typeof m === 'object' ? (m as Doc)[keyOf(m as Doc, 'value')] : m)).filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase()))];
  }
  return { displayName: text(d[keyOf(d, 'displayName')], 'displayName', true)!, externalId: text(d[keyOf(d, 'externalId')], 'externalId', false), members };
}

const meta = (resourceType: 'User' | 'Group', created: Date, updated: Date, location: string) =>
  ({ resourceType, created: created.toISOString(), lastModified: updated.toISOString(), location });

/** Removes the top-level attributes listed in excludedAttributes (never id or schemas). */
export function exclude(resource: Doc, names: Set<string>): Doc {
  if (!names.size) return resource;
  return Object.fromEntries(Object.entries(resource).filter(([k]) => k === 'id' || k === 'schemas' || !names.has(k.toLowerCase())));
}

export interface ScimUserRow {
  id: string; userName: string; externalId: string | null; active: boolean; attributes: unknown; createdAt: Date; updatedAt: Date;
  groups?: { group: { id: string; displayName: string } }[];
}

export function renderUser(u: ScimUserRow, base: string): Doc {
  const attrs = (u.attributes && typeof u.attributes === 'object' ? u.attributes : {}) as Doc;
  const extensions = Object.keys(attrs).filter((k) => /^urn:/i.test(k));
  return {
    schemas: [SCHEMA.user, ...extensions],
    id: u.id,
    ...(u.externalId ? { externalId: u.externalId } : {}),
    userName: u.userName,
    ...attrs,
    active: u.active,
    groups: (u.groups ?? []).map((g) => ({ value: g.group.id, display: g.group.displayName, $ref: `${base}/Groups/${g.group.id}` })),
    meta: meta('User', u.createdAt, u.updatedAt, `${base}/Users/${u.id}`),
  };
}

export interface ScimGroupRow {
  id: string; displayName: string; externalId: string | null; createdAt: Date; updatedAt: Date;
  members?: { scimUser: { id: string; userName: string } }[];
}

export function renderGroup(g: ScimGroupRow, base: string): Doc {
  return {
    schemas: [SCHEMA.group],
    id: g.id,
    ...(g.externalId ? { externalId: g.externalId } : {}),
    displayName: g.displayName,
    ...(g.members ? { members: g.members.map((m) => ({ value: m.scimUser.id, display: m.scimUser.userName, $ref: `${base}/Users/${m.scimUser.id}` })) } : {}),
    meta: meta('Group', g.createdAt, g.updatedAt, `${base}/Groups/${g.id}`),
  };
}

/** The document a PATCH works on: the stored attributes with userName, externalId and active put back. */
export const userDoc = (u: ScimUserRow): Doc => ({
  ...((u.attributes && typeof u.attributes === 'object' ? u.attributes : {}) as Doc),
  userName: u.userName, ...(u.externalId ? { externalId: u.externalId } : {}), active: u.active,
});
