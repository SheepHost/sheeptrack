import { Interval, Math_, PropFilter, QueryFilters, SeriesDef, TrendsQuery, TrendsResult } from '../../core/api-analytics';
import { cleanFilters } from '../analytics-shared/analysis';
import { Serie } from '../analytics-shared/series-chart';

export interface SeriesDraft { event: string; math: Math_; property: string; properties: PropFilter[] }
export interface InsightDraft { series: SeriesDraft[]; formula: string; interval: Interval; breakdown: string; compare: boolean; chart: 'line' | 'area' | 'bar' }
export const NEEDS_PROPERTY: Math_[] = ['sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'];
export const LETTERS = 'ABCDE';
export const emptySeries = (): SeriesDraft => ({ event: '', math: 'total', property: '', properties: [] });
export const DEFAULT_DRAFT: InsightDraft = { series: [{ ...emptySeries(), event: '$pageview' }], formula: '', interval: 'day', breakdown: '', compare: false, chart: 'line' };
/** `?q=` of a trend of `event` (total count, other settings at their defaults). */
export const trendLink = (event: string): string => JSON.stringify({ series: [{ ...emptySeries(), event }] });

/** Series ids are reassigned A, B, C... after dropping empty rows, so formulas always refer to the visible order. */
export function buildQuery(d: InsightDraft, filters: QueryFilters): TrendsQuery | null {
  const kept = d.series.filter((s) => s.event.trim() && (!NEEDS_PROPERTY.includes(s.math) || s.property.trim())).slice(0, 5);
  if (!kept.length) return null;
  const series: SeriesDef[] = kept.map((s, i) => ({ id: LETTERS[i], event: s.event.trim(), math: s.math, ...(NEEDS_PROPERTY.includes(s.math) ? { property: s.property.trim() } : {}), properties: cleanFilters(s.properties) }));
  const formula = d.formula.trim().toUpperCase();
  return {
    interval: d.interval, series, filters,
    ...(d.breakdown.trim() ? { breakdown: { property: d.breakdown.trim(), limit: 5 } } : formula ? { formula } : {}),
    ...(d.compare ? { compare: true } : {}),
  };
}

/** Chart series of a trends result: formula series after the plain ones, previous period dashed. */
export function toChartSeries(r: TrendsResult, prevLabel: string): Serie[] {
  const name = (s: { label: string; breakdown?: string }) => (s.breakdown !== undefined ? `${s.label} · ${s.breakdown}` : s.label);
  const cur = [...r.series, ...(r.formula ? [r.formula] : [])];
  const prev = r.previous ? [...r.previous.series, ...(r.previous.formula ? [r.previous.formula] : [])] : [];
  return [...cur.map((s) => ({ name: name(s), values: s.data })), ...prev.map((s) => ({ name: `${name(s)} (${prevLabel})`, values: s.data, dashed: true }))];
}

/** Index of the last bucket starting at or before `ts` (null when the annotation precedes the first bucket). */
export function annotationIndex(buckets: string[], ts: string): number | null {
  const t = Date.parse(ts);
  let idx: number | null = null;
  buckets.forEach((b, i) => { if (Date.parse(b.length === 10 ? b + 'T00:00:00' : b) <= t) idx = i; });
  return idx;
}
