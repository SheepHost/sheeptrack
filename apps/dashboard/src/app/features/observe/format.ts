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

/** Axis label of a trends bucket ("2026-10-14T00:00:00"): clock time for hourly data, day/month otherwise. */
export function bucketLabel(bucket: string, unit: 'hour' | 'day', lang: string): string {
  const d = new Date(bucket);
  return unit === 'hour' ? d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
}

/** Path of a URL for compact display; falls back to the raw value (screens, relative paths). */
export function shortUrl(u: string | null | undefined): string {
  if (!u) return '-';
  try { const x = new URL(u); return x.pathname + x.search; } catch { return u; }
}

/** `resource.value()` throws while the resource is in error state; this reads it safely. */
export const valueOf = <T>(r: { hasValue(): boolean; value(): T }): T | undefined => (r.hasValue() ? r.value() : undefined);

/** HTTP status behind a resource error (Angular wraps loader errors in `cause`). */
export function httpStatus(e: unknown): number | undefined {
  const x = e as { status?: unknown; cause?: { status?: unknown } } | null;
  const s = x?.cause?.status ?? x?.status;
  return typeof s === 'number' ? s : undefined;
}
