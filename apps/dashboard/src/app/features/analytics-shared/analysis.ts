import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, WritableSignal, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subscription } from 'rxjs';
import { AnalyticsApi, PROP_OPS, PropFilter, QueryFilters, toQueryFilters } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';

export interface Analysis<T> {
  /** Last good result: kept while a new one computes so the chart can interpolate. */
  data: WritableSignal<T | null>;
  loading: WritableSignal<boolean>;
  error: WritableSignal<string | null>;
  /** The failure is a 404: the item was deleted or is out of reach, retrying would not help. */
  missing: WritableSignal<boolean>;
  reload(): void;
}

/** The server's validation message(s), else `fallback`, else the HTTP status. */
export function errorMessage(e: unknown, fallback?: string): string {
  const m = e instanceof HttpErrorResponse ? (e.error as { message?: string | string[] } | null)?.message : undefined;
  if (m?.length) return Array.isArray(m) ? m.join(', ') : m;
  return fallback ?? (e instanceof HttpErrorResponse ? e.statusText || String(e.status) : String(e));
}

const STATUS_KEYS: Record<number, string> = { 0: 'ana.err.network', 403: 'ana.err.forbidden', 404: 'ana.err.missing', 413: 'ana.err.tooLarge', 429: 'ana.err.busy', 503: 'ana.err.busy' };
/** Why a request failed, in the language of the page. Only a refused value (400) keeps the server's own words, which say what is wrong. */
export function failureText(t: (key: string) => string, e: unknown): string {
  if (!(e instanceof HttpErrorResponse)) return errorMessage(e);
  if ((e.error as { error?: string } | null)?.error === 'dashboard_changed') return t('dashboards.conflict');
  const key = STATUS_KEYS[e.status] ?? (e.status >= 500 ? 'ana.err.server' : null);
  return key ? t(key) : errorMessage(e);
}

/**
 * Runs `call(request)` whenever the reactive `request` changes (debounced) and ignores stale answers. The previous result stays while a
 * new one computes (the chart can interpolate) and after a failure of the *same* request (so "Retry" does not flash empty); a failure of
 * another request (other project, other filters) never keeps showing the data of the first one. `request` is also read again on `reload()`,
 * so it should build anything that depends on the clock (a "last hour" range) when it is called, not cache it.
 */
export function analysis<R, T>(request: () => R | null, call: (r: R) => Observable<T>, debounceMs = 250): Analysis<T> {
  const data = signal<T | null>(null), loading = signal(false), error = signal<string | null>(null), missing = signal(false);
  const t = inject(I18n).t;
  let sub: Subscription | undefined, timer: ReturnType<typeof setTimeout> | undefined, key: string | null = null;
  const fire = (r: R | null) => {
    sub?.unsubscribe();
    if (r === null) { key = null; data.set(null); error.set(null); missing.set(false); loading.set(false); return; }
    const k = JSON.stringify(r);
    loading.set(true); error.set(null); missing.set(false);
    let obs: Observable<T>;
    try { obs = call(r); } catch (e) { if (k !== key) { key = null; data.set(null); } error.set(failureText(t, e)); loading.set(false); return; } // e.g. an id the API choke point refuses
    sub = obs.subscribe({
      next: (v) => { key = k; data.set(v); loading.set(false); },
      error: (e) => { if (k !== key) { key = null; data.set(null); } missing.set(e instanceof HttpErrorResponse && e.status === 404); error.set(failureText(t, e)); loading.set(false); },
    });
  };
  let first = true;
  effect((onCleanup) => {
    const r = request();
    onCleanup(() => clearTimeout(timer));
    untracked(() => {
      if (first || debounceMs === 0) { first = false; fire(r); } else { timer = setTimeout(() => fire(r), debounceMs); if (r !== null) loading.set(true); }
    });
  });
  inject(DestroyRef).onDestroy(() => { clearTimeout(timer); sub?.unsubscribe(); });
  return { data, loading, error, missing, reload: () => untracked(() => fire(request())) };
}

/**
 * Runs analytics query `kind` for the current project; `query` gets the global filters and returns null while incomplete.
 * The filters are converted on each call (not cached), so Reload on a relative range (last hour) starts from the current time.
 */
export function runAnalysis<T>(kind: string, query: (filters: QueryFilters) => object | null): Analysis<T> {
  const ws = inject(Workspace), filters = inject(GlobalFilters), api = inject(AnalyticsApi);
  const req = () => { const p = ws.project()?.id, q = query(toQueryFilters(filters.value(), ws.project()?.timezone)); return p && q ? { p, q } : null; };
  return analysis(req, (r) => api.run<T>(r.p, kind, r.q));
}

/** localStorage that never throws (private mode, blocked site data): a draft is a convenience, never required. */
function local(op: (s: Storage) => string | null | void): string | null {
  try { return op(localStorage) ?? null; } catch { return null; }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Does `v` have the shape of `fb`? Arrays hold arrays (of objects when the default does), objects hold objects, primitives keep their type. */
function sameShape(fb: unknown, v: unknown): boolean {
  if (Array.isArray(fb)) return Array.isArray(v) && (!isObject(fb[0]) || v.every(isObject));
  if (isObject(fb)) return isObject(v);
  return typeof v === typeof fb;
}
/** Plain objects only (not null, not an array). */
export const isRecord = isObject;
/** `v` when it is one of `allowed`, else `fallback`: a hand-edited link or an old draft may hold any string. */
export const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed as readonly unknown[]).includes(v) ? (v as T) : fallback;
/** `v` when it is a string, else `fallback`. */
export const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
/** The usable filters of a draft read from a link or localStorage: objects with a text key and a known operator; the rest is dropped. */
export function sanitizeFilters(v: unknown): PropFilter[] {
  if (!Array.isArray(v)) return [];
  return v.filter((f): f is PropFilter => isObject(f) && typeof f['key'] === 'string' && (PROP_OPS as readonly unknown[]).includes(f['op']));
}

/** A draft read back from a link or localStorage is untrusted: keep only the fields that have the right shape, the defaults for the rest. */
export function mergeDraft<T>(fallback: T, parsed: unknown): T {
  const fb = fallback as Record<string, unknown>;
  if (!isObject(fb) || !isObject(parsed)) return fallback;
  const out: Record<string, unknown> = { ...fb };
  for (const [k, v] of Object.entries(parsed)) {
    if (k === '__proto__') continue;
    if (!(k in fb) || sameShape(fb[k], v)) out[k] = v;
  }
  return out as T;
}

/**
 * Editor state kept in a JSON query parameter, so a link reproduces the analysis. Global filters stay in their own keys.
 * With `store`, the last draft is also kept per project in localStorage and restored when the URL carries none (back from another view).
 * `normalize` checks what was read (nested rows, allowed values): it returns the cleaned draft, or throws to fall back to the defaults.
 * A malformed link or draft never breaks the page: the defaults are used, and the next write replaces the bad value in the URL and in localStorage.
 */
export function persisted<T>(key: string, fallback: T, store?: string, normalize?: (v: T) => T): WritableSignal<T> {
  const router = inject(Router), route = inject(ActivatedRoute);
  let init = fallback;
  const isStr = typeof fallback === 'string'; // plain strings (tabs) are stored raw, objects as JSON
  const slot = () => `st.draft.${store}.${route.snapshot.queryParamMap.get('project') ?? ''}`;
  try {
    const raw = route.snapshot.queryParamMap.get(key) ?? (store ? local((l) => l.getItem(slot())) : null);
    if (raw) init = isStr ? (raw as T) : (mergeDraft(fallback, JSON.parse(raw)) as T);
    if (raw && normalize) init = normalize(init);
  } catch { init = fallback; /* malformed link or draft: use defaults */ }
  const s = signal(init);
  effect((onCleanup) => {
    const v = isStr ? (s() as string) : JSON.stringify(s());
    const param = v === (isStr ? fallback : JSON.stringify(fallback)) ? null : v;
    if (store) local((l) => (param === null ? l.removeItem(slot()) : l.setItem(slot(), param)));
    let t: ReturnType<typeof setTimeout>;
    const write = () => {
      // An in-flight navigation (a nav click) would be cancelled by ours: wait for it; leaving the page clears the timer.
      if (router.currentNavigation()) { t = setTimeout(write, 100); return; }
      if (route.snapshot.queryParamMap.get(key) !== param) void router.navigate([], { queryParams: { [key]: param }, queryParamsHandling: 'merge', replaceUrl: true });
    };
    t = setTimeout(write, 400);
    onCleanup(() => clearTimeout(t));
  });
  return s;
}

/** Bucket "2026-10-22T00:00:00" -> short label in the active language (hour buckets keep the time). */
export function bucketLabel(b: string, interval: string, lang: string): string {
  const d = new Date(b.length === 10 ? `${b}T00:00:00` : b);
  return interval === 'hour' ? d.toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
}

/** A calendar day "2026-10-22" as a date of the active language, with its year (it is a day of the project, not an instant to convert). */
export const dayLabel = (day: string, lang: string): string => new Date(`${day.slice(0, 10)}T00:00:00`).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Drop incomplete filters before sending: an empty key, a comparison (gt, gte, lt, lte) with no finite number yet, or an `in` with no item.
 * The server answers 400 for those, and the form sends them on every keystroke while the user is still typing.
 */
export const cleanFilters = (f: PropFilter[] | undefined): PropFilter[] | undefined => {
  const complete = (x: PropFilter): boolean => {
    if (!x.key.trim()) return false;
    if (['gt', 'gte', 'lt', 'lte'].includes(x.op)) return (typeof x.value === 'number' || (typeof x.value === 'string' && x.value.trim() !== '')) && Number.isFinite(Number(x.value));
    if (x.op === 'in') return Array.isArray(x.value) && x.value.length > 0;
    return true;
  };
  const out = (f ?? []).filter(complete);
  return out.length ? out : undefined;
};
