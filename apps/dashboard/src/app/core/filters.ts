import { Injectable, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { distinctUntilChanged, map } from 'rxjs';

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
  /** Only people in this cohort / not in this one (cohort ids of the project). */
  cohort?: string | null;
  notCohort?: string | null;
  /** The custom range of the link was longer than MAX_DAYS: `from` is not the one asked for (the shell says so). */
  clamped?: true;
}

const KEYS = ['org', 'project', 'range', 'from', 'to', 'env', 'version', 'cohort', 'notCohort'] as const;
/** What the server takes as a cohort id. */
const COHORT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cohortId = (v: unknown): string | null => (typeof v === 'string' && COHORT_ID.test(v) ? v : null);
const one = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const DAY_MS = 86400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day (2026-02-31 has the right shape but is not one: `new Date()` would roll it over or give Invalid Date). */
const date = (v: unknown): string | null => {
  if (typeof v !== 'string' || !ISO_DAY.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v ? null : v;
};
/** Custom bounds given the wrong way round (hand-edited link) are put back in order rather than ignored. */
export const orderedDates = (from: string | null, to: string | null): [string | null, string | null] => (from && to && ISO_DAY.test(from) && ISO_DAY.test(to) && from > to ? [to, from] : [from, to]);

// ---- days of a time zone: the project's (the one the server cuts its days in), else the browser's ----
const clocks = new Map<string, Intl.DateTimeFormat>();
function clock(tz = ''): Intl.DateTimeFormat {
  let f = clocks.get(tz);
  if (!f) {
    const o: Intl.DateTimeFormatOptions = { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' };
    try { f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: tz }); } catch { f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' }); } // unknown zone: UTC, like the server
    clocks.set(tz, f);
  }
  return f;
}
/** What the clock of the zone shows at an instant, as the UTC time that has the same digits. */
function wallClock(at: Date, tz?: string): number {
  if (!tz) return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes(), at.getSeconds(), at.getMilliseconds());
  const p = Object.fromEntries(clock(tz).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p['year'], p['month'] - 1, p['day'], p['hour'], p['minute'], p['second']) + at.getUTCMilliseconds();
}
/** The instant at which the clock of the zone shows `wall`: the first of the two when it happens twice, just after the gap when it is skipped. */
function fromWall(wall: number, tz?: string): Date {
  const offset = (t: number) => wallClock(new Date(t), tz) - t;
  const before = wall - offset(wall - DAY_MS), after = wall - offset(wall + DAY_MS);
  return new Date([before, after].sort((a, b) => a - b).find((t) => wallClock(new Date(t), tz) === wall) ?? before);
}
/** `at` moved by `n` calendar days, at the same time of day (a day lasts 23 or 25 h when the clocks change). */
export const shiftDays = (at: Date, n: number, tz?: string): Date => fromWall(wallClock(at, tz) + n * DAY_MS, tz);
/** Calendar day of an instant -> `YYYY-MM-DD`. */
export const localDay = (d: Date, tz?: string): string => new Date(wallClock(d, tz)).toISOString().slice(0, 10);
/** `day` shifted by `n` calendar days (UTC arithmetic on the string: no clock, no DST). */
const shiftDay = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** Length of the default custom range, in days (the picker pre-fills it; a range with only `to` is completed with it). */
export const CUSTOM_DAYS = 7;
/** The default custom range: the last 7 days, today included. */
export const defaultCustom = (now = new Date(), tz?: string): { from: string; to: string } => { const to = localDay(now, tz); return { from: shiftDay(to, 1 - CUSTOM_DAYS), to }; };

/** Longest period the server answers for, in days. */
export const MAX_DAYS = 400;
/**
 * A custom range edited in the picker, kept within MAX_DAYS: the bound that was just changed stays, the other one follows.
 * null when it already fits.
 */
export function limitRange(r: { from: string | null; to: string | null }, before: { from: string | null }): { from: string; to: string } | null {
  if (!date(r.from) || !date(r.to) || Math.abs(Date.parse(r.to!) - Date.parse(r.from!)) < MAX_DAYS * DAY_MS) return null;
  const forward = r.from! < r.to!, span = forward ? MAX_DAYS - 1 : 1 - MAX_DAYS;
  return r.from !== before.from ? { from: r.from!, to: shiftDay(r.from!, span) } : { from: shiftDay(r.to!, -span), to: r.to! };
}

/** Midnight that starts the calendar day `YYYY-MM-DD` in the zone; null when it is not a real day. */
export const dayStart = (day: string | null, tz?: string): Date | null => (date(day) ? fromWall(Date.parse(`${day}T00:00:00Z`), tz) : null);
/** Midnight that ends the day (exclusive bound). */
export const dayEnd = (day: string | null, tz?: string): Date | null => (date(day) ? dayStart(shiftDay(day!, 1), tz) : null);

export function parseFilters(q: Params): Filters {
  let range = RANGES.includes(q['range']) ? (q['range'] as RangeKey) : DEFAULT_RANGE;
  let [from, to] = range === 'custom' ? orderedDates(date(q['from']), date(q['to'])) : [null, null];
  // A custom range needs a bound: without any, the screen would say "Custom" while showing the default period.
  if (range === 'custom' && !from && !to) range = DEFAULT_RANGE;
  // With only an end, the range is the 7 days that end there (what the data shows, so the inputs show it too).
  else if (range === 'custom' && !from && to) from = shiftDay(to, 1 - CUSTOM_DAYS);
  // Longer than the server accepts (a hand-edited or old link): the latest part of it. With no end it runs up to today; one day less, the project may be a day ahead.
  const oldest = from && (to ? shiftDay(to, 1 - MAX_DAYS) : shiftDay(localDay(new Date()), 2 - MAX_DAYS));
  const clamped = !!oldest && from! < oldest;
  if (clamped) from = oldest;
  return { org: one(q['org']), project: one(q['project']), range, from, to, env: one(q['env']), version: one(q['version']), cohort: cohortId(q['cohort']), notCohort: cohortId(q['notCohort']), ...(clamped ? { clamped } : {}) };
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

/** The cohorts of the filters, as the analyses take them. */
export const cohortFilter = (f: Pick<Filters, 'cohort' | 'notCohort'>): { cohortIds?: string[]; excludeCohortIds?: string[] } =>
  ({ ...(f.cohort ? { cohortIds: [f.cohort] } : {}), ...(f.notCohort ? { excludeCohortIds: [f.notCohort] } : {}) });

/** Only the non-default global filters, as a flat query object (for routerLink). */
export function activeParams(f: Filters): Params {
  const p = serializeFilters(f);
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v != null));
}

@Injectable({ providedIn: 'root' })
export class GlobalFilters {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  // A new object on every query-param change would refetch every resource when only an unrelated param (a sort, a page filter) moved: keep the same one while the filters are equal.
  readonly value = toSignal(this.route.queryParams.pipe(map(parseFilters), distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b))), { initialValue: parseFilters({}) });
  readonly params = computed(() => activeParams(this.value()));

  set(patch: Partial<Filters>): Promise<boolean> {
    // A cohort belongs to its project. A project restored into a link that named none keeps the cohort of the link.
    const now = this.value().project;
    if (now && patch.project !== undefined && patch.project !== now) patch = { cohort: null, notCohort: null, ...patch };
    return this.router.navigate([], { queryParams: serializeFilters(patch), queryParamsHandling: 'merge', replaceUrl: true });
  }
}
