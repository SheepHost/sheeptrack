/** "1:05", "12:03:09" from milliseconds. */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

export function countryName(code: string | null | undefined, lang: string): string {
  if (!code) return '-';
  try { return new Intl.DisplayNames([lang], { type: 'region' }).of(code.toUpperCase()) ?? code; } catch { return code; }
}

/** Path of a URL for compact display; falls back to the raw value (screens, relative paths). */
export function shortUrl(u: string | null | undefined): string {
  if (!u) return '-';
  try { const x = new URL(u); return x.pathname + x.search; } catch { return u; }
}

/** Page of a visit in plain words: "Home" for the root, else its path. */
export const pageLabel = (t: (key: string) => string, url: string | null | undefined): string => { const p = shortUrl(url); return p === '/' ? t('sessions.journey.home') : p; };

/**
 * Who a visitor is, for a person: the id given by the site (`identify`) as it is, and "Anonymous visitor 64e1" for the random id
 * of the SDK (its last characters keep two visitors apart). null: the caller may not see personal data.
 */
export function visitorName(t: (key: string, params?: Record<string, string | number>) => string, id: string | null | undefined): string {
  if (id === null) return t('sessions.userHidden');
  if (!id) return t('sessions.anonymous');
  return /^anon_[\w-]{8,}$/.test(id) ? t('sessions.anonymousId', { id: id.slice(-4) }) : id;
}

/** `resource.value()` throws while the resource is in error state; this reads it safely. */
export const valueOf = <T>(r: { hasValue(): boolean; value(): T }): T | undefined => (r.hasValue() ? r.value() : undefined);

/** HTTP status behind a resource error (Angular wraps loader errors in `cause`). */
export function httpStatus(e: unknown): number | undefined {
  const x = e as { status?: unknown; cause?: { status?: unknown } } | null;
  const s = x?.cause?.status ?? x?.status;
  return typeof s === 'number' ? s : undefined;
}
