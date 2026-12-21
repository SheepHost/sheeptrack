/**
 * Keeps personal data and secrets out of the logs. Applied to every log line by the pino hook in app.module.ts,
 * and usable on its own where a value is logged on purpose (mask an address rather than print it).
 */
import { IncomingMessage, ServerResponse } from 'node:http';

const EMAIL_LOCAL = /[A-Za-z0-9._%+-]/;
const EMAIL_DOMAIN = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/y;

/**
 * Same matches as /[A-Za-z0-9._%+-]+@domain/g, found from each "@" instead of from every character: a regex scan would
 * retry the local part from each start in a long run and take quadratic time on a long log line.
 */
function redactEmails(s: string): string {
  let out = '', last = 0, at = s.indexOf('@');
  while (at !== -1) {
    let start = at;
    while (start > last && EMAIL_LOCAL.test(s[start - 1])) start--; // "@" is not a local char: each walk stops at the previous one
    if (start < at) {
      EMAIL_DOMAIN.lastIndex = at + 1;
      if (EMAIL_DOMAIN.exec(s)) {
        out += s.slice(last, start) + '[email]';
        last = EMAIL_DOMAIN.lastIndex;
        at = s.indexOf('@', last);
        continue;
      }
    }
    at = s.indexOf('@', at + 1);
  }
  return last ? out + s.slice(last) : s;
}
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
const BEARER = /\b(Bearer|Basic)\s+[\w.~+/=-]+/gi;
/** SheepTrack keys (sk_ private, pk_ public) and Stripe-style secrets. */
const KEY = /\b(?:sk|pk|rk|whsec)_[A-Za-z0-9_-]{8,}/g;
const QUERY_SECRET = /([?&;](?:token|key|api_?key|access_token|id_token|refresh_token|code|state|secret|password|sig|signature|invite|session|email)=)[^&\s"'#]*/gi;
const IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
// A full 8-group address, or any form with "::" (a clock time such as 12:30:45 never matches).
const IPV6 = /(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:)?\d{1,3}(?:\.\d{1,3}){3}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![\w:])/gi;
/** Random tokens: 43-char base64url (randomToken(32)) and longer, or 32+ hex (hashes). UUIDs and short ids stay readable. */
const LONG_HEX = /\b[0-9a-f]{32,}\b/gi;
const LONG_B64 = /(?<![\w-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{40,}(?![\w-])/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Replaces emails, JWTs, bearer credentials, API keys, secrets in query strings, IP addresses and long random tokens. */
export function redactText(s: string): string {
  if (!s) return s;
  return redactEmails(s
    .replace(JWT, '[jwt]')
    .replace(BEARER, '$1 [redacted]')
    .replace(QUERY_SECRET, '$1[redacted]'))
    .replace(KEY, '[key]')
    .replace(LONG_HEX, '[token]')
    .replace(LONG_B64, (m) => (UUID.test(m) ? m : '[token]'))
    .replace(IPV6, '[ip]')
    .replace(IPV4, '[ip]');
}

/** "alice@example.com" becomes "a***@example.com": enough to tell two accounts apart when debugging, no more. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '[email]';
  return `${email[0]}***${email.slice(at)}`;
}

/** Path of a request URL as it may be logged: no query string, no fragment, and the share-link and invitation tokens masked. */
export function redactPath(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const path = url.split(/[?#]/)[0] ?? '';
  return redactText(path.replace(/^((?:\/api\/v1\/share|\/api\/v1\/invitations|\/invitation)\/)[^/]+/, (m, prefix: string) => (m === '/api/v1/invitations/accept' ? m : `${prefix}[token]`)));
}

/** Message of anything thrown, redacted. */
export function errMessage(e: unknown): string {
  return redactText(e instanceof Error ? e.message : String(e));
}

/**
 * Arguments of one logger call, redacted: the pino `hooks.logMethod` of the app. The `req` and `res` of the merged object stay as they are:
 * the serializers of app.module.ts read them (a copy has no `headersSent`, so the status was logged as null) and keep only the method,
 * the redacted path and the status, never a header.
 */
export function redactLogArgs<T extends unknown[]>(args: T): T {
  return args.map((a) => {
    const out = redactLogValue(a);
    if (a === null || typeof a !== 'object' || a instanceof Error || Array.isArray(a)) return out;
    const { req, res } = a as { req?: unknown; res?: unknown };
    if (req instanceof IncomingMessage) (out as { req: unknown }).req = req;
    if (res instanceof ServerResponse) (out as { res: unknown }).res = res;
    return out;
  }) as T;
}

/** pino serializers of the request log: no headers, query strings or client IPs (keys, cookies, SEC-04); the share-link token in the path is masked. */
export const logSerializers = {
  req: (r: IncomingMessage & { id?: unknown }) => ({ id: r.id, method: r.method, url: redactPath(r.url) }),
  res: (r: { statusCode: number }) => ({ statusCode: r.statusCode }),
};

/** Redacts every string inside a log argument (objects and errors included). Bounded depth, cycle-safe, never throws. */
export function redactLogValue(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof v === 'string') return redactText(v);
  if (v === null || typeof v !== 'object' || depth > 4) return v;
  if (seen.has(v)) return v;
  seen.add(v);
  if (v instanceof Error) {
    const copy = Object.create(Object.getPrototypeOf(v)) as Error;
    for (const k of Object.getOwnPropertyNames(v)) {
      const d = Object.getOwnPropertyDescriptor(v, k)!;
      if ('value' in d) d.value = k === 'message' || k === 'stack' ? redactText(String(d.value)) : redactLogValue(d.value, depth + 1, seen);
      Object.defineProperty(copy, k, d);
    }
    return copy;
  }
  if (Array.isArray(v)) return v.map((x) => redactLogValue(x, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = redactLogValue(x, depth + 1, seen);
  return out;
}
