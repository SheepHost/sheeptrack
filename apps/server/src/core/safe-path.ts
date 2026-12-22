/**
 * A path of this site to come back to after a sign-in, or undefined. Only `/something` is accepted: `//host` and `/\host` (browsers read
 * both as another site), schemes, backslashes, spaces and control characters (dropped by browsers inside a URL) are refused.
 */
export function safePath(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 1000 || !v.startsWith('/') || v.startsWith('//') || /[\\\x00-\x20\x7f]/.test(v)) return undefined;
  try { if (new URL(v, 'http://site.invalid').origin !== 'http://site.invalid') return undefined; } catch { return undefined; }
  return v;
}
