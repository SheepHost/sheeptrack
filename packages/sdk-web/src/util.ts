export const SENSITIVE_PARAMS = ['token', 'access_token', 'id_token', 'refresh_token', 'password', 'pwd', 'secret', 'key', 'api_key', 'apikey', 'auth', 'authorization', 'code', 'session', 'sid', 'email', 'mail', 'signature', 'sig', 'otp', 'jwt', 'bearer', 'refresh', 'client_secret', 'phone', 'q', 'search'];

export function uuid7(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let t = Date.now();
  for (let i = 5; i >= 0; i--) { b[i] = t % 256; t = Math.floor(t / 256); }
  b[6] = (b[6] & 15) | 0x70; b[8] = (b[8] & 63) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const trunc = (s: unknown, n: number) => String(s ?? '').slice(0, n);

/** Pre-signed URL parameters (AWS S3 / GCS): the signature and the temporary credentials travel in the query string. */
const SIGNED_URL_PARAM = /^x-(amz|goog)-/i;

/** Absolute URL without credentials, sensitive query params, or a hash that is not a plain route. */
export function cleanUrl(u: string, drop: string[]): string {
  try {
    const x = new URL(u, location.href);
    x.username = x.password = '';
    for (const k of [...x.searchParams.keys()]) if (drop.includes(k.toLowerCase()) || SIGNED_URL_PARAM.test(k)) x.searchParams.delete(k);
    if (!/^#\/[^?=&]*$/.test(x.hash)) x.hash = '';
    return x.href;
  } catch { return ''; }
}

/** Quota with a refill: `max` at once, then one more every `ms`. A counter "per page load" would stop capturing for good in a single-page app left open. */
export const bucket = (max: number, ms: number) => {
  let n = max, last = Date.now();
  return () => { const t = Date.now(); n = Math.min(max, n + (t - last) / ms); last = t; return n >= 1 && (n--, true); };
};

/** Free text without e-mail addresses, Bearer tokens and JWTs (error messages and console output: whatever the page printed). */
export const redactText = (t: string) => t
  .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
  .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '[jwt]')
  .replace(/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]');
/** Attribute / text value that is an e-mail address or holds a JWT. */
export const sensitiveValue = (v: string) => v.length <= 1000 && (v.includes('@') || v.includes('eyJ')) && (/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/.test(v) || /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/.test(v)); // bounded: the regexes are quadratic on a long run of word characters (a base64 attribute)
/**
 * A file name that looks like an e-mail address: retina assets ("logo@2x.png", "bg@2x.Dk3j.png"), fonts...
 * One word after the @ (a pixel density and a build hash at most): "jane@example.com.png" is an address and is not spared.
 */
const ASSET_NAME = /@(?:\d(?:\.\d)?x?\.)?[\w-]+\.(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|woff2?|ttf|otf|eot|css)$/i;
/**
 * CSS text (rrweb's inlined _cssText, inline styles): e-mail addresses and JWTs are replaced in place, so the rest of the sheet survives (#79).
 * Same bound as sensitiveValue.
 */
export const redactCss = (v: string) => v.length > 1000 || !(v.includes('@') || v.includes('eyJ')) ? v : v
  .replace(/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, '[jwt]')
  .replace(/[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => (ASSET_NAME.test(m) ? m : '[email]'));

/** '*' = any run of characters. Linear matching, no RegExp: a pattern such as `*a*a*a*b` freezes a regex on the page's main thread. */
export function glob(p: string, s: string): boolean {
  if (p.length > 200) return false;
  let i = 0, j = 0, star = -1, m = 0;
  while (i < s.length) {
    if (p[j] === '*') { star = j++; m = i; }
    else if (j < p.length && p[j] === s[i]) { i++; j++; }
    else if (star >= 0) { j = star + 1; i = ++m; }
    else return false;
  }
  while (p[j] === '*') j++;
  return j === p.length;
}

/** Short CSS path (max 4 levels, tag + #id or first plain class). Never uses text content. */
export function selector(el: Element): string {
  const parts: string[] = [];
  for (let e: Element | null = el, i = 0; e && e !== document.documentElement && i < 4; e = e.parentElement, i++) {
    let s = e.tagName.toLowerCase();
    if (e.id && /^[\w-]{1,40}$/.test(e.id) && !/\d{3,}/.test(e.id)) { parts.unshift(`${s}#${e.id}`); break; }
    const c = [...e.classList].find((x) => /^[a-zA-Z][\w-]{0,30}$/.test(x) && !/\d{3,}/.test(x));
    if (c) s += `.${c}`;
    parts.unshift(s);
  }
  return parts.join(' > ').slice(0, 120);
}

/** gzip when CompressionStream exists (the server detects it by its magic bytes); text/plain avoids the CORS preflight. A Blob is already packed. */
export async function pack(s: string | Blob): Promise<Blob> {
  if (typeof s !== 'string') return s;
  try {
    if (typeof CompressionStream === 'undefined') throw 0;
    return new Blob([await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).blob()], { type: 'text/plain' });
  } catch { return new Blob([s], { type: 'text/plain' }); } // no gzip, or it failed: the server takes plain text as well
}

/** A deep copy through JSON, or undefined when the value cannot be serialised (circular, BigInt, a throwing toJSON): it is what will be sent, and detached from the host's objects. */
export function ser<T>(v: T): T | undefined {
  try { return JSON.parse(JSON.stringify(v)); } catch { return undefined; }
}
