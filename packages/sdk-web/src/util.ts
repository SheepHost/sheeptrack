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

/** Absolute URL without credentials, sensitive query params, or a hash that is not a plain route. */
export function cleanUrl(u: string, drop: string[]): string {
  try {
    const x = new URL(u, location.href);
    x.username = x.password = '';
    for (const k of [...x.searchParams.keys()]) if (drop.includes(k.toLowerCase())) x.searchParams.delete(k);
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

/** gzip when CompressionStream exists; text/plain avoids the CORS preflight. */
export async function pack(s: string): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') return new Blob([s], { type: 'text/plain' });
  const z = await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return new Blob([z], { type: 'text/plain' });
}

export function ua(): { os: string; os_version?: string; browser: string; browser_version?: string } {
  const s = navigator.userAgent;
  const m = (r: RegExp) => s.match(r)?.[1];
  const os = /Windows/.test(s) ? 'Windows' : /Android/.test(s) ? 'Android' : /iPhone|iPad|iPod/.test(s) ? 'iOS' : /Mac OS X/.test(s) ? 'macOS' : /CrOS/.test(s) ? 'ChromeOS' : /Linux/.test(s) ? 'Linux' : 'Other';
  const os_version = m(/(?:Windows NT|Android|OS|Mac OS X) ([\d._]+)/)?.replace(/_/g, '.');
  const [browser, r] = /Edg\//.test(s) ? ['Edge', /Edg\/([\d.]+)/] : /OPR\//.test(s) ? ['Opera', /OPR\/([\d.]+)/] : /Firefox\//.test(s) ? ['Firefox', /Firefox\/([\d.]+)/] : /Chrome\//.test(s) ? ['Chrome', /Chrome\/([\d.]+)/] : /Safari\//.test(s) ? ['Safari', /Version\/([\d.]+)/] : ['Other', /$^/];
  return { os, os_version, browser: browser as string, browser_version: m(r as RegExp) };
}
