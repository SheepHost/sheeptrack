import { Interval, MATHS, Math_, PropFilter, QueryFilters, SeriesDef, TrendsQuery, TrendsResult } from '../../core/api-analytics';
import { cleanFilters, isRecord, oneOf, sanitizeFilters, text } from '../analytics-shared/analysis';
import { Serie } from '../analytics-shared/series-chart';

export interface SeriesDraft { event: string; math: Math_; property: string; properties: PropFilter[] }
export interface InsightDraft { series: SeriesDraft[]; formula: string; interval: Interval; breakdown: string; compare: boolean; chart: 'line' | 'area' | 'bar' }
export const NEEDS_PROPERTY: Math_[] = ['sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'];
export const LETTERS = 'ABCDE';
export const emptySeries = (): SeriesDraft => ({ event: '', math: 'total', property: '', properties: [] });
export const DEFAULT_DRAFT: InsightDraft = { series: [{ ...emptySeries(), event: '$pageview' }], formula: '', interval: 'day', breakdown: '', compare: false, chart: 'line' };
/** A draft read from a link, a widget or localStorage may hold anything: keep the usable series (at most 5) and known values, else the defaults. */
export function normalizeDraft(d: InsightDraft): InsightDraft {
  const series = (Array.isArray(d.series) ? d.series : []).filter(isRecord).slice(0, 5).map((s): SeriesDraft => ({
    event: text(s['event']), math: oneOf(s['math'], MATHS, 'total'), property: text(s['property']), properties: sanitizeFilters(s['properties']),
  }));
  return { ...d, series: series.length ? series : DEFAULT_DRAFT.series, interval: oneOf(d.interval, ['hour', 'day', 'week'], 'day'), chart: oneOf(d.chart, ['line', 'area', 'bar'], 'line') };
}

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
    // The formula field is only shown with 2+ series and no breakdown: it must not be sent (and fail on a series that is gone) when hidden.
    ...(d.breakdown.trim() ? { breakdown: { property: d.breakdown.trim(), limit: 5 } } : formula && series.length > 1 ? { formula } : {}),
    ...(d.compare ? { compare: true } : {}),
  };
}

/** Chart series of a trends result: formula series after the plain ones, previous period dashed. */
export function toChartSeries(r: TrendsResult, prevLabel: string): Serie[] {
  const name = (s: { label: string; breakdown?: string }) => (s.breakdown !== undefined ? `${s.label} · ${s.breakdown}` : s.label);
  const cur = [...r.series, ...(r.formula ? [r.formula] : [])];
  const prev = r.previous ? [...r.previous.series, ...(r.previous.formula ? [r.previous.formula] : [])] : [];
  return [...cur.map((s) => ({ name: name(s), values: s.data, total: s.total })), ...prev.map((s) => ({ name: `${name(s)} (${prevLabel})`, values: s.data, total: s.total, dashed: true }))];
}

/** Wall-clock "YYYY-MM-DDTHH:mm:ss" of an instant in a time zone (the buckets are wall times of the project, not instants). */
export function wallTime(ts: string, tz: string): string | null {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return null;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(t).map((x) => [x.type, x.value]));
    return `${p['year']}-${p['month']}-${p['day']}T${p['hour']}:${p['minute']}:${p['second']}`;
  } catch { return new Date(t).toISOString().slice(0, 19); } // unknown zone: UTC
}

/** Index of the last bucket starting at or before `ts` (null when the annotation precedes the first bucket). Buckets are wall times of the project's zone `tz`. */
export function annotationIndex(buckets: string[], ts: string, tz = 'UTC'): number | null {
  const at = wallTime(ts, tz);
  if (at === null) return null;
  let idx: number | null = null;
  buckets.forEach((b, i) => { if ((b.length === 10 ? b + 'T00:00:00' : b) <= at) idx = i; });
  return idx;
}
