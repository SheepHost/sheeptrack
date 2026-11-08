import { HttpErrorResponse } from '@angular/common/http';
import { WritableSignal, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subscription } from 'rxjs';
import { AnalyticsApi, PropFilter, QueryFilters, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';

export interface Analysis<T> {
  /** Last good result: kept while a new one computes so the chart can interpolate. */
  data: WritableSignal<T | null>;
  loading: WritableSignal<boolean>;
  error: WritableSignal<string | null>;
  reload(): void;
}

/** The server's validation message(s), else `fallback`, else the HTTP status. */
export function errorMessage(e: unknown, fallback?: string): string {
  const m = e instanceof HttpErrorResponse ? (e.error as { message?: string | string[] } | null)?.message : undefined;
  if (m?.length) return Array.isArray(m) ? m.join(', ') : m;
  return fallback ?? (e instanceof HttpErrorResponse ? e.statusText || String(e.status) : String(e));
}

/**
 * Runs `call(request)` whenever the reactive `request` changes (debounced), ignores stale answers and never clears
 * the previous result on error, so the UI can offer "Retry" without flashing empty.
 */
export function analysis<R, T>(request: () => R | null, call: (r: R) => Observable<T>, debounceMs = 250): Analysis<T> {
  const data = signal<T | null>(null), loading = signal(false), error = signal<string | null>(null);
  let sub: Subscription | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (r: R | null) => {
    sub?.unsubscribe();
    if (r === null) { loading.set(false); return; }
    loading.set(true); error.set(null);
    sub = call(r).subscribe({
      next: (v) => { data.set(v); loading.set(false); },
      error: (e) => { error.set(errorMessage(e)); loading.set(false); },
    });
  };
  let first = true;
  effect((onCleanup) => {
    const r = request();
    onCleanup(() => clearTimeout(timer));
    untracked(() => {
      if (first || debounceMs === 0) { first = false; fire(r); } else timer = setTimeout(() => fire(r), debounceMs);
      if (r !== null) loading.set(true);
    });
  });
  return { data, loading, error, reload: () => untracked(() => fire(request())) };
}

/** Runs analytics query `kind` for the current project; `query` gets the global filters and returns null while incomplete. */
export function runAnalysis<T>(kind: string, query: (filters: QueryFilters) => object | null): Analysis<T> {
  const ws = inject(Workspace), filters = inject(GlobalFilters), api = inject(AnalyticsApi);
  const req = computed(() => { const p = ws.project()?.id, q = query(toQueryFilters(filters.value())); return p && q ? { p, q } : null; });
  return analysis(req, (r) => api.run<T>(r.p, kind, r.q));
}

/** localStorage that never throws (private mode, blocked site data): a draft is a convenience, never required. */
function local(op: (s: Storage) => string | null | void): string | null {
  try { return op(localStorage) ?? null; } catch { return null; }
}

/**
 * Editor state kept in a JSON query parameter, so a link reproduces the analysis. Global filters stay in their own keys.
 * With `store`, the last draft is also kept per project in localStorage and restored when the URL carries none (back from another view).
 */
export function persisted<T>(key: string, fallback: T, store?: string): WritableSignal<T> {
  const router = inject(Router), route = inject(ActivatedRoute);
  let init = fallback;
  const isStr = typeof fallback === 'string'; // plain strings (tabs) are stored raw, objects as JSON
  const slot = () => `st.draft.${store}.${route.snapshot.queryParamMap.get('project') ?? ''}`;
  try {
    const raw = route.snapshot.queryParamMap.get(key) ?? (store ? local((l) => l.getItem(slot())) : null);
    if (raw) init = isStr ? (raw as T) : ({ ...fallback, ...(JSON.parse(raw) as object) } as T);
  } catch { /* malformed link or draft: use defaults */ }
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

const nf = (digits: number) => new Intl.NumberFormat(typeof document !== 'undefined' ? document.documentElement.lang || undefined : undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const pct = (v: number | null | undefined, digits = 1): string => (v == null ? '-' : `${nf(digits).format(v * 100)}%`);

/** 90 -> "1.5 min", 7200 -> "2 h", 400000 -> "4.6 d". */
export function duration(s: number | null | undefined): string {
  if (s == null) return '-';
  const f = nf(1);
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${f.format(s / 60)} min`;
  if (s < 86400) return `${f.format(s / 3600)} h`;
  return `${f.format(s / 86400)} d`;
}

/** Bucket "2026-10-22T00:00:00" -> short label in the active language (hour buckets keep the time). */
export function bucketLabel(b: string, interval: string, lang: string): string {
  const d = new Date(b.length === 10 ? `${b}T00:00:00` : b);
  return interval === 'hour' ? d.toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
}

/** Drop incomplete filters before sending (empty key). */
export const cleanFilters = (f: PropFilter[] | undefined): PropFilter[] | undefined => {
  const out = (f ?? []).filter((x) => x.key.trim());
  return out.length ? out : undefined;
};
