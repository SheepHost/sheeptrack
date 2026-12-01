export const SENSITIVE_PARAMS = ['token', 'access_token', 'id_token', 'refresh_token', 'password', 'pwd', 'secret', 'key', 'api_key', 'apikey', 'auth', 'authorization', 'code', 'session', 'sid', 'email', 'mail', 'signature', 'sig', 'otp'];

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
