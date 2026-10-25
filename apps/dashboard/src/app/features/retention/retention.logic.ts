import { PropFilter, QueryFilters, RetentionCohort, RetentionQuery } from '../../core/api-analytics';
import { cleanFilters } from '../analytics-shared/analysis';

export interface RetentionDraft { startEvent: string; returnEvent: string; period: 'day' | 'week'; periods: number; startProperties: PropFilter[] }
export const DEFAULT_DRAFT: RetentionDraft = { startEvent: '$pageview', returnEvent: '$pageview', period: 'day', periods: 8, startProperties: [] };

export function buildQuery(d: RetentionDraft, filters: QueryFilters): RetentionQuery | null {
  if (!d.startEvent.trim() || !d.returnEvent.trim()) return null;
  return { startEvent: d.startEvent.trim(), returnEvent: d.returnEvent.trim(), period: d.period, periods: Math.min(52, Math.max(1, d.periods)), startProperties: cleanFilters(d.startProperties), filters };
}

/** Weighted average retention per column: only cohorts old enough to have that column (non-null) count. */
export function average(cohorts: RetentionCohort[], columns: number): (number | null)[] {
  return Array.from({ length: columns }, (_, k) => {
    let size = 0, kept = 0;
    for (const c of cohorts) if (c.retained[k] != null) { size += c.size; kept += c.retained[k]!; }
    return size ? kept / size : null;
  });
}

/** 0-100 colour intensity of a cell, scaled to the strongest rate in the matrix so small rates stay readable. */
export const intensity = (rate: number | null, max: number): number => (rate == null || max <= 0 ? 0 : Math.round(10 + 80 * Math.min(1, rate / max)));
