// Turns the result of one dashboard widget into numbers a mail client can show: a headline value, its change against the previous period,
// and a few rows. Charts are left out on purpose: a picture that fails to load in a mail client is worse than a number.
import type { Translate } from './i18n.js';

export type Fmt = 'number' | 'percent' | 'duration' | 'decimal';
export interface Metric {
  label: string;
  value: number | null;
  /** The same figure for the previous period; absent when the analysis has no comparison. */
  previous?: number | null;
  fmt: Fmt;
  /** Short note next to the value (success / failure for a correlation). */
  tag?: string;
}
export interface WidgetSummary {
  title: string;
  type: string;
  /** `denied`: the recipient's custom role does not let them see this widget in the dashboard either (personal data). */
  state: 'ok' | 'empty' | 'unavailable' | 'denied';
  headline?: Metric;
  /** Listed under the headline. `bars`: drawn with a bar proportional to the largest value. */
  rows: Metric[];
  bars: boolean;
  lists: { title: string; rows: Metric[] }[];
}

/** Rows kept per list: the mail stays readable, the dashboard has the rest. */
export const TOP_ROWS = 8;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' ? (v as Record<string, any>) : {});
const sum = (v: unknown) => arr<number>(v).reduce((a, b) => a + (num(b) ?? 0), 0);
const clip = (s: string | number | null | undefined, n = 80) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export const unavailable = (title: string, type: string): WidgetSummary => ({ title, type, state: 'unavailable', rows: [], bars: false, lists: [] });
/** A widget left out for this recipient: only its title goes out, never a figure. */
export const denied = (title: string, type: string): WidgetSummary => ({ title, type, state: 'denied', rows: [], bars: false, lists: [] });
const base = (title: string, type: string): WidgetSummary => ({ title, type, state: 'ok', rows: [], bars: false, lists: [] });

/** `result` is what the analysis answered for the period, `previous` the same analysis one period earlier (trends, funnels and the web summary only). */
export function summarize(type: string, title: string, result: unknown, previous: unknown, t: Translate): WidgetSummary {
  const r = obj(result), p = previous === undefined ? undefined : obj(previous);
  const s = base(title, type);
  switch (type) {
    case 'trends': return trends(s, r, p, t);
    case 'funnel': return funnel(s, r, p, t);
    case 'web': return web(s, r, p, t);
    case 'retention': return retention(s, r, t);
    case 'paths': return paths(s, r, t);
    case 'lifecycle': return lifecycle(s, r, t);
    case 'stickiness': return stickiness(s, r, t);
    case 'correlation': return correlation(s, r, t);
    case 'attribution': return attribution(s, r, t);
    default: return unavailable(title, type); // a widget type this version does not know (a newer dashboard)
  }
}

const empty = (s: WidgetSummary): WidgetSummary => ({ ...s, state: 'empty' });

function retention(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  const rates = arr<number | null>(r.averageRates), unit = r.period === 'week' ? 'retention.week' : 'retention.day';
  const first = num(rates[1]);
  if (!rates.length || first === null) return empty(s);
  s.headline = { label: `${t('retention')} · ${t(unit, { n: 1 })}`, value: first, fmt: 'percent' };
  s.rows = rates.slice(2, 5).flatMap((v, i) => (num(v) === null ? [] : [{ label: t(unit, { n: i + 2 }), value: num(v), fmt: 'percent' as const }]));
  return s;
}

function paths(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  const sessions = num(r.sessions) ?? 0;
  s.headline = { label: t('sessions'), value: sessions, fmt: 'number' };
  s.rows = arr<{ source: string; target: string; sessions: number }>(r.transitions).slice(0, 5).map((x) => ({ label: `${clip(x.source, 40)} → ${clip(x.target, 40)}`, value: num(x.sessions), fmt: 'number' }));
  s.bars = true;
  return sessions === 0 && !s.rows.length ? empty(s) : s;
}

function lifecycle(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  const n = sum(r.new), ret = sum(r.returning), res = sum(r.resurrecting), dor = sum(r.dormant);
  s.headline = { label: t('lc.new'), value: n, fmt: 'number' };
  // A new user is new once; the other states are counted again in every bucket, so their total is not a number of people.
  const tag = t(r.interval === 'week' ? 'lc.sum.week' : 'lc.sum.day');
  s.rows = [{ label: t('lc.returning'), value: ret, fmt: 'number', tag }, { label: t('lc.resurrecting'), value: res, fmt: 'number', tag }, { label: t('lc.dormant'), value: dor, fmt: 'number', tag }];
  return n + ret + res + dor === 0 ? empty(s) : s;
}

function stickiness(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  const total = num(r.totalUsers) ?? 0, week = r.interval === 'week';
  s.headline = { label: t('users'), value: total, fmt: 'number' };
  s.rows = arr<{ active: number; users: number }>(r.buckets).filter((b) => (num(b.users) ?? 0) > 0).slice(0, TOP_ROWS)
    .map((b) => ({ label: t(`stickiness${week ? '.week' : ''}.${b.active === 1 ? 'one' : 'other'}` as 'stickiness.one', { n: b.active }), value: num(b.users), fmt: 'number' as const }));
  s.bars = true;
  return total === 0 ? empty(s) : s;
}

function correlation(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  s.rows = arr<{ kind: string; key: string; value?: string; oddsRatio: number; correlation: string }>(r.items).slice(0, 5).map((x) => {
    const label = x.kind === 'property' ? `${clip(x.key, 40)} = ${clip(x.value, 40)}` : clip(x.key);
    return { label, value: num(x.oddsRatio), fmt: 'decimal' as const, tag: `${t(x.correlation === 'success' ? 'corr.success' : 'corr.failure')} (${t('corr.odds')})` };
  });
  return s.rows.length ? s : empty(s);
}

function attribution(s: WidgetSummary, r: Record<string, any>, t: Translate): WidgetSummary {
  const conversions = num(r.conversions) ?? 0;
  s.headline = { label: t('conversions'), value: conversions, fmt: 'number' };
  s.rows = arr<{ label: string; lastTouch: number }>(r.rows).slice(0, 5).map((x) => ({ label: `${t('attribution')} · ${clip(x.label)}`, value: num(x.lastTouch), fmt: 'number' }));
  s.bars = true;
  return conversions === 0 && !s.rows.length ? empty(s) : s;
}

/** "$pageview" (or "$pageview (unique)") reads as the dashboard writes it; an event of the project keeps its own name. */
const eventName = (name: unknown, t: Translate, as: 'pageview' | 'pageviews'): string => String(name ?? '').replace(/^\$pageview(?= \(|$)/, t(as));
const groupName = (value: unknown, t: Translate): string => (value === '(none)' ? t('none') : String(value));

const seriesOf = (r: Record<string, any>): Record<string, any>[] => (r.formula ? [r.formula] : arr<Record<string, any>>(r.series));

function trends(s: WidgetSummary, r: Record<string, any>, p: Record<string, any> | undefined, t: Translate): WidgetSummary {
  const series = seriesOf(r);
  if (!series.length) return { ...s, state: 'empty' };
  const prevSeries = p ? seriesOf(p) : [];
  const key = (x: Record<string, any>) => `${x.label ?? ''}\u0000${x.breakdown ?? ''}`;
  const prev = new Map(prevSeries.map((x) => [key(x), num(x.total)]));
  /** The same series one period earlier: matched by label, or the only one there is on each side. */
  const previousOf = (x: Record<string, any>): number | null => {
    if (prev.has(key(x))) return prev.get(key(x)) ?? null;
    return prevSeries.length === 1 && series.length === 1 ? num(prevSeries[0].total) : null;
  };
  const metrics: Metric[] = series.map((x) => ({
    label: clip(x.breakdown === undefined ? eventName(x.label ?? x.id, t, 'pageviews') : groupName(x.breakdown, t)), value: num(x.total), fmt: 'number',
    ...(p ? { previous: previousOf(x) } : {}),
  }));
  const split = series.some((x) => x.breakdown !== undefined);
  if (split) { s.rows = metrics.slice(0, TOP_ROWS); s.bars = true; }
  else { s.headline = metrics[0]; s.rows = metrics.slice(1, TOP_ROWS); }
  return s;
}

function funnel(s: WidgetSummary, r: Record<string, any>, p: Record<string, any> | undefined, t: Translate): WidgetSummary {
  const groups = arr<Record<string, any>>(r.groups), prevGroups = arr<Record<string, any>>(p?.groups);
  const g = groups[0];
  if (!g) return { ...s, state: 'empty' };
  const count = (steps: unknown, i: number) => num(arr<Record<string, any>>(steps).at(i)?.count);
  if (g.breakdown !== undefined) { // one line per group, compared with the same group one period earlier (whatever its rank was)
    s.rows = groups.slice(0, TOP_ROWS).map((x) => ({
      label: clip(groupName(x.breakdown, t)), value: num(x.conversionRate), fmt: 'percent' as const, tag: t('converted', { n: count(x.steps, -1) ?? 0, total: count(x.steps, 0) ?? 0 }),
      ...(p ? { previous: num(prevGroups.find((y) => y.breakdown === x.breakdown)?.conversionRate) } : {}),
    }));
    s.bars = true;
    return s;
  }
  const pg = prevGroups[0];
  s.headline = { label: t('conversion'), value: num(g.conversionRate), fmt: 'percent', ...(p ? { previous: num(pg?.conversionRate) } : {}) };
  s.rows = arr<Record<string, any>>(g.steps).slice(0, TOP_ROWS).map((x, i) => ({ label: `${x.index ?? i + 1}. ${clip(eventName(x.event, t, 'pageview'))}`, value: num(x.count), fmt: 'number' as const, ...(p ? { previous: count(pg?.steps, i) } : {}) }));
  s.bars = true;
  return s;
}

function web(s: WidgetSummary, r: Record<string, any>, p: Record<string, any> | undefined, t: Translate): WidgetSummary {
  const at = (k: string, fmt: Fmt, label: string): Metric => ({ label, value: num(r[k]), fmt, ...(p ? { previous: num(p[k]) } : {}) });
  s.headline = at('pageviews', 'number', t('pageviews'));
  s.rows = [at('visitors', 'number', t('visitors')), at('sessions', 'number', t('sessions')), at('bounceRate', 'percent', t('bounce')), at('avgSessionSeconds', 'duration', t('avgSession'))];
  const top = (k: string) => arr<{ value: string; pageviews: number }>(r[k]).slice(0, 5).map((x) => ({ label: clip(groupName(x.value || '(none)', t), 60), value: num(x.pageviews), fmt: 'number' as const }));
  const pages = top('pages'), sources = top('sources');
  s.lists = [...(pages.length ? [{ title: t('topPages'), rows: pages }] : []), ...(sources.length ? [{ title: t('topSources'), rows: sources }] : [])];
  return (s.headline.value ?? 0) === 0 && !pages.length ? { ...s, state: 'empty' } : s;
}

/** Change of a metric against its previous period: relative for counts, in points for rates; `null` when there is nothing to compare with. */
export function change(m: Metric): { kind: 'relative' | 'points' | 'new' | 'flat'; amount: number } | null {
  if (m.previous === undefined || m.value === null || m.previous === null) return null;
  if (m.fmt === 'percent') { const d = (m.value - m.previous) * 100; return Math.abs(d) < 0.05 ? { kind: 'flat', amount: 0 } : { kind: 'points', amount: d }; }
  if (m.previous === 0) return m.value === 0 ? { kind: 'flat', amount: 0 } : { kind: 'new', amount: 0 };
  const d = ((m.value - m.previous) / Math.abs(m.previous)) * 100;
  return Math.abs(d) < 0.05 ? { kind: 'flat', amount: 0 } : { kind: 'relative', amount: d };
}
