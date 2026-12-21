import { PropFilter, QueryFilters, RetentionCohort, RetentionQuery } from '../../core/api-analytics';
import { cleanFilters, oneOf, sanitizeFilters } from '../analytics-shared/analysis';

export interface RetentionDraft { startEvent: string; returnEvent: string; period: 'day' | 'week'; periods: number; startProperties: PropFilter[] }
export const DEFAULT_DRAFT: RetentionDraft = { startEvent: '$pageview', returnEvent: '$pageview', period: 'day', periods: 8, startProperties: [] };

/** A draft read from a link, a widget or localStorage may hold anything: keep known values and usable filters. */
export const normalizeDraft = (d: RetentionDraft): RetentionDraft => ({ ...d, period: oneOf(d.period, ['day', 'week'], 'day'), startProperties: sanitizeFilters(d.startProperties) });

/** A whole number in [min, max]; `fallback` when the value is not a finite number (a hand-edited link, an older widget). */
export const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

export function buildQuery(d: RetentionDraft, filters: QueryFilters): RetentionQuery | null {
  if (!d.startEvent.trim() || !d.returnEvent.trim()) return null;
  return { startEvent: d.startEvent.trim(), returnEvent: d.returnEvent.trim(), period: d.period, periods: clampInt(d.periods, 1, 52, DEFAULT_DRAFT.periods), startProperties: cleanFilters(d.startProperties), filters };
}

/** Weighted average retention per column: only cohorts old enough to have that column (non-null) count. */
export function average(cohorts: RetentionCohort[], columns: number): (number | null)[] {
  return Array.from({ length: columns }, (_, k) => {
    let size = 0, kept = 0;
    for (const c of cohorts) if (c.retained[k] != null) { size += c.size; kept += c.retained[k]!; }
    return size ? kept / size : null;
  });
}

/** Columns no cohort has reached yet are unknown, not 0 %: the curve stops at the last known one instead of falling to zero. */
export function knownColumns(avg: (number | null)[]): number {
  let n = avg.length;
  while (n > 0 && avg[n - 1] === null) n--;
  return n;
}
/** "D3" / "W3" ("J3" / "S3" in French): the heading of a retention column. */
export const columnLabel = (t: (key: string, p?: Record<string, string | number>) => string, period: 'day' | 'week', n: number): string => t(period === 'week' ? 'retention.week' : 'retention.day', { n });

/** 0-100 colour intensity of a cell, scaled to the strongest rate in the matrix so small rates stay readable. */
export const intensity = (rate: number | null, max: number): number => (rate == null || max <= 0 ? 0 : Math.round(10 + 80 * Math.min(1, rate / max)));
