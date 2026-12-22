import { Interval, MATHS, Math_, PropFilter, QueryFilters, SeriesDef, TrendsQuery, TrendsResult } from '../../core/api-analytics';
import { cleanFilters, isRecord, oneOf, sanitizeFilters, text } from '../analytics-shared/analysis';
import { Serie } from '../analytics-shared/series-chart';

export const CHARTS = ['line', 'area', 'bar'] as const;
export type ChartType = (typeof CHARTS)[number];
export interface SeriesDraft { event: string; math: Math_; property: string; properties: PropFilter[] }
export interface InsightDraft { series: SeriesDraft[]; formula: string; interval: Interval; breakdown: string; compare: boolean; chart: ChartType }
export const NEEDS_PROPERTY: Math_[] = ['sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'];
export const LETTERS = 'ABCDE';
export const emptySeries = (): SeriesDraft => ({ event: '', math: 'total', property: '', properties: [] });
export const DEFAULT_DRAFT: InsightDraft = { series: [{ ...emptySeries(), event: '$pageview' }], formula: '', interval: 'day', breakdown: '', compare: false, chart: 'line' };
/** A draft read from a link, a widget or localStorage may hold anything: keep the usable series (at most 5) and known values, else the defaults. */
export function normalizeDraft(d: InsightDraft): InsightDraft {
  const series = (Array.isArray(d.series) ? d.series : []).filter(isRecord).slice(0, 5).map((s): SeriesDraft => ({
    event: text(s['event']), math: oneOf(s['math'], MATHS, 'total'), property: text(s['property']), properties: sanitizeFilters(s['properties']),
  }));
  return { ...d, series: series.length ? series : DEFAULT_DRAFT.series, interval: oneOf(d.interval, ['hour', 'day', 'week'], 'day'), chart: oneOf(d.chart, CHARTS, 'line') };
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

/** The query as a widget keeps it: with the way it is drawn, which the analysis itself does not need. */
export const widgetParams = (q: TrendsQuery | null, chart: ChartType): TrendsQuery | null => (q && chart !== 'line' ? { ...q, chart } : q);

type T = (key: string, params?: Record<string, string | number>) => string;
/** Events of the SDK that have a plain name; any other event is shown under the name the project gave it. */
const EVENT_KEYS: Record<string, string> = { $pageview: 'overview.pageviews', $error: 'overview.errors' };
/** "Page views (Unique users)", "order (Average, amount)": the name of a series in the language of the page (the server answers "$pageview (unique)"). */
export function seriesLabel(t: T, d: Pick<SeriesDef, 'event' | 'math' | 'property'>): string {
  const event = EVENT_KEYS[d.event] ? t(EVENT_KEYS[d.event]) : d.event, math = d.math ?? 'total';
  return math === 'total' ? event : `${event} (${t('insights.math.' + math)}${d.property ? `, ${d.property}` : ''})`;
}
/** The label the server gives a series (sql/trends.ts): tells that a result still on screen belongs to an earlier query. */
const serverLabel = (d: SeriesDef): string => `${d.event}${(d.math ?? 'total') === 'total' ? '' : ` (${d.math}${d.property ? ` ${d.property}` : ''})`}`;
/** The server's reasons to refuse a trend that a person can act on, in the language of the page; anything else as it is. */
export function trendsError(t: T, message: string | null): string | null {
  if (!message) return message;
  if (/^(Invalid formula|Unknown series)/.test(message)) return t('insights.badFormula');
  return message.startsWith('Too many values') ? t('insights.tooMany') : message;
}

/**
 * Chart series of a trends result: formula series after the plain ones, previous period dashed.
 * `local`: the series as asked, to name them in the language of the page instead of with the server's labels (kept when the series was given a label of its own).
 */
export function toChartSeries(r: TrendsResult, prevLabel: string, local?: { t: T; series?: SeriesDef[] }): Serie[] {
  const label = (s: { id: string; label: string }) => { const d = local?.series?.find((x) => x.id === s.id && serverLabel(x) === s.label); return d ? seriesLabel(local!.t, d) : s.label; };
  const value = (b: string) => (local && b === '(none)' ? local.t('insights.none') : b);
  const name = (s: { id: string; label: string; breakdown?: string }) => (s.breakdown !== undefined ? `${label(s)} · ${value(s.breakdown)}` : label(s));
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

const STEP_MS: Record<Interval, number> = { hour: 3600_000, day: 86400_000, week: 7 * 86400_000 };
const wallParts = (b: string): string => (b.length === 10 ? b + 'T00:00:00' : b.slice(0, 19));

/**
 * Index of the bucket that contains `ts`; null when the annotation is before the first bucket or after the end of the last one (a note
 * from last month does not belong on today's bar). Buckets are wall times of the project's zone `tz`; `interval` is their length (inferred
 * from the last two buckets, else a day, when not given).
 */
export function annotationIndex(buckets: string[], ts: string, tz = 'UTC', interval?: Interval): number | null {
  const at = wallTime(ts, tz);
  if (at === null || !buckets.length) return null;
  let idx: number | null = null;
  buckets.forEach((b, i) => { if (wallParts(b) <= at) idx = i; });
  if (idx === null) return null;
  if (idx === buckets.length - 1) {
    const last = Date.parse(wallParts(buckets[idx]) + 'Z'), prev = buckets.length > 1 ? Date.parse(wallParts(buckets[idx - 1]) + 'Z') : NaN;
    const step = interval ? STEP_MS[interval] : last > prev ? last - prev : STEP_MS.day;
    if (Number.isNaN(last) || Date.parse(at + 'Z') >= last + step) return null;
  }
  return idx;
}

/** The instant (ISO, UTC) at which calendar day `day` (YYYY-MM-DD) starts in time zone `tz`: what a note "on that day" must be stamped with to land on that day's bucket. */
export function dayStartIso(day: string, tz: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const want = day + 'T00:00:00', guess = Date.parse(want + 'Z');
  if (Number.isNaN(guess)) return null;
  // Offset of the zone around that day, then corrected once (the offset at the corrected instant may differ across a DST change).
  let t = guess;
  for (let k = 0; k < 3; k++) {
    const seen = wallTime(new Date(t).toISOString(), tz);
    if (seen === null) return null;
    if (seen === want) break;
    t -= Date.parse(seen + 'Z') - guess;
  }
  return new Date(t).toISOString();
}

/** Calendar day (YYYY-MM-DD) of an instant in zone `tz`, for listing a note under the day it is drawn on. */
export const dayInZone = (ts: string, tz: string): string => (wallTime(ts, tz) ?? ts).slice(0, 10);
