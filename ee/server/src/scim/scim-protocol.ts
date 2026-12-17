import { HttpException } from '@nestjs/common';

/** Schema URNs (RFC 7643 §8.7, RFC 7644 §3). */
export const SCHEMA = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  enterpriseUser: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
  patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
  spc: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
  resourceType: 'urn:ietf:params:scim:schemas:core:2.0:ResourceType',
  schema: 'urn:ietf:params:scim:schemas:core:2.0:Schema',
} as const;

export const SCIM_CONTENT_TYPE = 'application/scim+json; charset=utf-8';

/** The parts of Express's request and response these routes use (the edition does not depend on express itself). */
export interface HttpRequest { params?: Record<string, string>; headers: Record<string, string | string[] | undefined>; ip?: string }
export interface HttpResponse {
  setHeader(name: string, value: string): unknown;
  status(code: number): HttpResponse;
  type(t: string): HttpResponse;
  send(body: string): unknown;
}

/** Page size: what an identity provider gets when it asks for more (Okta asks 100, Entra pages by 100). */
export const MAX_COUNT = 200;

/** RFC 7644 §3.12 detail types, sent with a 400. */
export type ScimType = 'invalidFilter' | 'tooMany' | 'uniqueness' | 'mutability' | 'invalidSyntax' | 'invalidPath' | 'noTarget' | 'invalidValue' | 'invalidVers' | 'sensitive';

/**
 * An answer in the SCIM error format (RFC 7644 §3.12). `detail` is what Okta and Entra show to the administrator in their provisioning
 * logs, so it says what to do, in plain words.
 */
export class ScimError extends HttpException {
  constructor(readonly scimStatus: number, readonly detail: string, readonly scimType?: ScimType, readonly retryAfter?: number) {
    super(detail, scimStatus);
  }
}

export const errorBody = (status: number, detail: string, scimType?: ScimType) =>
  ({ schemas: [SCHEMA.error], status: String(status), ...(scimType ? { scimType } : {}), detail });

export const notFound = (what: 'User' | 'Group', id: string) => new ScimError(404, `${what} ${id} not found`);

/** startIndex is 1-based (RFC 7644 §3.4.2.4); a value below 1 means 1. count below 0 means 0 (totals only), above MAX_COUNT is capped. */
export function paging(startIndex: unknown, count: unknown): { skip: number; take: number; startIndex: number } {
  const int = (v: unknown, d: number) => {
    if (v === undefined || v === '') return d;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ScimError(400, `Paging parameters must be numbers`, 'invalidValue');
    return Math.trunc(n);
  };
  const s = Math.max(1, int(startIndex, 1));
  const c = Math.min(MAX_COUNT, Math.max(0, int(count, 100)));
  return { skip: s - 1, take: c, startIndex: s };
}

export const listResponse = (resources: unknown[], total: number, startIndex: number) =>
  ({ schemas: [SCHEMA.list], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources });

/** `excludedAttributes=members` (Entra asks for it on every group read): the comma list, lower-cased. */
export const excluded = (q: unknown): Set<string> =>
  new Set(typeof q === 'string' ? q.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : []);

/**
 * SCIM booleans as identity providers send them: true/false, and "True"/"False" strings (Entra ID before its 2020 compliance fix still
 * sends them for apps created without the feature flag). Anything else is refused rather than read as false.
 */
export function scimBool(v: unknown, attr: string): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) return v.trim().toLowerCase() === 'true';
  throw new ScimError(400, `${attr} must be true or false`, 'invalidValue');
}

export const looksLikeEmail = (s: string) => s.length <= 254 && emailShape(s);

/**
 * `local@domain.tld` in plain string code (no backtracking regex): no white space, exactly one `@` with something before it, and a dot
 * in the domain with at least one character on each side. Linear in the length of `s`, whatever it holds.
 */
export function emailShape(s: string): boolean {
  if (/\s/.test(s)) return false;
  const at = s.indexOf('@');
  if (at < 1 || s.indexOf('@', at + 1) !== -1) return false;
  const domain = s.slice(at + 1);
  const dot = domain.indexOf('.', 1);
  return dot > 0 && dot < domain.length - 1;
}

/**
 * The e-mail of a SCIM user: the primary entry of `emails`, else the work one, else the first, else userName when it is an address
 * (Okta's default userName is the e-mail). Lower case. Null when none is an address.
 */
export function primaryEmail(emails: unknown, userName: string): string | null {
  const list = Array.isArray(emails) ? emails.filter((e): e is { value: string; primary?: unknown; type?: unknown } => !!e && typeof e === 'object' && typeof (e as { value?: unknown }).value === 'string') : [];
  const pick = list.find((e) => e.primary === true || e.primary === 'true' || e.primary === 'True')
    ?? list.find((e) => typeof e.type === 'string' && e.type.toLowerCase() === 'work') ?? list[0];
  const candidate = (pick?.value ?? userName).trim().toLowerCase();
  if (looksLikeEmail(candidate)) return candidate;
  const fallback = userName.trim().toLowerCase();
  return looksLikeEmail(fallback) ? fallback : null;
}
