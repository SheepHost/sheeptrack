import { Injectable, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { map } from 'rxjs';

export type RangeKey = '1h' | '24h' | '7d' | '30d' | '90d' | 'custom';
export const RANGES: RangeKey[] = ['1h', '24h', '7d', '30d', '90d', 'custom'];
export const DEFAULT_RANGE: RangeKey = '7d';

/** Global filters (FR-UI-03). Everything here lives in the URL query string so a link reproduces the view. */
export interface Filters {
  org: string | null;
  project: string | null;
  range: RangeKey;
  from: string | null; // YYYY-MM-DD, only when range === 'custom'
  to: string | null;
  env: string | null;  // null = all environments
  version: string | null;
}

const KEYS = ['org', 'project', 'range', 'from', 'to', 'env', 'version'] as const;
const one = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day (2026-02-31 has the right shape but is not one: `new Date()` would roll it over or give Invalid Date). */
const date = (v: unknown): string | null => {
  if (typeof v !== 'string' || !ISO_DAY.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v ? null : v;
};
/** Custom bounds given the wrong way round (hand-edited link) are put back in order rather than ignored. */
export const orderedDates = (from: string | null, to: string | null): [string | null, string | null] => (from && to && ISO_DAY.test(from) && ISO_DAY.test(to) && from > to ? [to, from] : [from, to]);

export function parseFilters(q: Params): Filters {
  const range = RANGES.includes(q['range']) ? (q['range'] as RangeKey) : DEFAULT_RANGE;
  const [from, to] = range === 'custom' ? orderedDates(date(q['from']), date(q['to'])) : [null, null];
  return { org: one(q['org']), project: one(q['project']), range, from, to, env: one(q['env']), version: one(q['version']) };
}

/** Defaults are omitted so URLs stay short; null removes the key when merged into the current query. */
export function serializeFilters(f: Partial<Filters>): Params {
  const out: Params = {};
  for (const k of KEYS) {
    if (!(k in f)) continue;
    const v = f[k];
    out[k] = v == null || v === '' || (k === 'range' && v === DEFAULT_RANGE) ? null : v;
  }
  if ('range' in f && f.range !== 'custom') { out['from'] = null; out['to'] = null; }
  return out;
}

/** Only the non-default global filters, as a flat query object (for routerLink). */
export function activeParams(f: Filters): Params {
  const p = serializeFilters(f);
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v != null));
}

@Injectable({ providedIn: 'root' })
export class GlobalFilters {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly value = toSignal(this.route.queryParams.pipe(map(parseFilters)), { initialValue: parseFilters({}) });
  readonly params = computed(() => activeParams(this.value()));

  set(patch: Partial<Filters>): Promise<boolean> {
    return this.router.navigate([], { queryParams: serializeFilters(patch), queryParamsHandling: 'merge', replaceUrl: true });
  }
}
