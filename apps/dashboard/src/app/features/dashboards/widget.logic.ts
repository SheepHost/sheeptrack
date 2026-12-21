import { FunnelQuery, QueryFilters, RetentionQuery, TrendsQuery, Widget } from '../../core/api-analytics';
import { UNIT_SECONDS, FunnelDraft, WindowUnit } from '../funnels/funnels.logic';
import { oneOf } from '../analytics-shared/analysis';
import { CHARTS, InsightDraft, emptySeries } from '../insights/insights.logic';
import { RetentionDraft } from '../retention/retention.logic';

export const WIDGET_ROUTE: Record<Widget['type'], { path: string; tab?: string }> = {
  trends: { path: '/trends' }, funnel: { path: '/funnels' }, retention: { path: '/retention' }, paths: { path: '/paths' },
  lifecycle: { path: '/paths', tab: 'lifecycle' }, stickiness: { path: '/paths', tab: 'stickiness' }, correlation: { path: '/paths', tab: 'correlation' },
  attribution: { path: '/paths', tab: 'attribution' }, web: { path: '/overview' },
};

/** Route of a widget; a type this version does not know (a newer server) just opens the dashboards. */
export const widgetRoute = (w: Pick<Widget, 'type'>): { path: string; tab?: string } => WIDGET_ROUTE[w.type] ?? { path: '/dashboards' };

// Saved params come from the server and were written by other versions: every list or number may be missing.
export function trendsToDraft(q: TrendsQuery): InsightDraft {
  return {
    series: (q.series ?? []).map((s) => ({ ...emptySeries(), event: s.event, math: s.math ?? 'total', property: s.property ?? '', properties: s.properties ?? [] })),
    formula: q.formula ?? '', interval: q.interval ?? 'day', breakdown: q.breakdown?.property ?? '', compare: !!q.compare, chart: oneOf(q.chart, CHARTS, 'line'),
  };
}

/** Picks the largest unit that divides the window exactly (1209600 s -> 14 days). */
export function funnelToDraft(q: FunnelQuery): FunnelDraft {
  const w = typeof q.windowSeconds === 'number' && Number.isFinite(q.windowSeconds) && q.windowSeconds > 0 ? q.windowSeconds : 14 * 86400;
  const unit = (['day', 'hour', 'minute'] as WindowUnit[]).find((u) => w % UNIT_SECONDS[u] === 0) ?? 'minute';
  return {
    steps: (q.steps ?? []).map((s) => ({ event: s.event, optional: s.optional, properties: s.properties })),
    windowValue: Math.max(1, Math.round(w / UNIT_SECONDS[unit])), windowUnit: unit, order: q.order ?? 'strict', breakdown: q.breakdown?.property ?? '', compare: !!q.compare,
  };
}

export const retentionToDraft = (q: RetentionQuery): RetentionDraft => ({
  startEvent: q.startEvent ?? '', returnEvent: q.returnEvent ?? '', period: q.period ?? 'day', periods: q.periods ?? 8, startProperties: q.startProperties ?? [],
});

/** Query-string (`q`, `tab`) that reopens a widget in its analysis view; unknown types just open the view. */
export function widgetQuery(w: Widget): Record<string, string> {
  const r = widgetRoute(w), p = w.params ?? {};
  const out: Record<string, string> = r.tab ? { tab: r.tab } : {};
  // Params this version cannot read must not take the whole dashboard down: the link then opens the view without a query.
  try {
    if (w.type === 'trends') out['q'] = JSON.stringify(trendsToDraft(p as unknown as TrendsQuery));
    else if (w.type === 'funnel') out['q'] = JSON.stringify(funnelToDraft(p as unknown as FunnelQuery));
    else if (w.type === 'retention') out['q'] = JSON.stringify(retentionToDraft(p as unknown as RetentionQuery));
  } catch { /* unreadable params: no query */ }
  return out;
}

/**
 * Params of a widget run under the toolbar of the dashboard: the period, environment and version shown there replace the ones saved with the
 * widget (a window saved as a relative one, "last 7 days", is then recomputed from the clock at every run, and "all environments" really means
 * all). What the widget filters on (properties, cohorts) is kept.
 */
export function withToolbar(params: Record<string, unknown>, bar: QueryFilters): Record<string, unknown> {
  const saved = (params['filters'] && typeof params['filters'] === 'object' ? params['filters'] : {}) as QueryFilters;
  const { lastDays: _d, lastHours: _h, dateFrom: _f, dateTo: _t, environment: _e, appVersion: _v, ...kept } = saved;
  return { ...params, filters: { ...kept, ...bar } };
}

/** Moves item `i` by `by` positions; null when nothing would change (at the ends, out of range), so no save is made for it. */
export function moveItem<T>(a: T[], i: number, by: number): T[] | null {
  const j = i + by;
  if (!Number.isInteger(i) || i < 0 || i >= a.length || j < 0 || j >= a.length || by === 0) return null;
  const c = [...a];
  [c[i], c[j]] = [c[j], c[i]];
  return c;
}

/**
 * "Getting started" dashboard given to every new project: visitors, top pages, and a funnel from a page view to a
 * key event the team renames (`signup` is a placeholder). Rolling 30 days, so it stays current. `t` translates titles.
 */
export function starterDashboard(t: (key: string) => string): { name: string; widgets: Widget[] } {
  const filters = { lastDays: 30 };
  const visitors: TrendsQuery = { interval: 'day', series: [{ id: 'A', event: '$pageview', math: 'unique' }, { id: 'B', event: '$pageview', math: 'total' }], filters };
  const pages: TrendsQuery = { interval: 'day', series: [{ id: 'A', event: '$pageview', math: 'total' }], breakdown: { property: 'url', limit: 5 }, filters };
  const funnel: FunnelQuery = { steps: [{ event: '$pageview' }, { event: 'signup' }], windowSeconds: 86400, order: 'strict', filters };
  const w = (title: string, type: Widget['type'], params: object): Widget => ({ title: t(title), type, params: params as Record<string, unknown> });
  return {
    name: t('dashboards.starter'),
    widgets: [w('dashboards.starter.visitors', 'trends', visitors), w('dashboards.starter.pages', 'trends', pages), w('dashboards.starter.funnel', 'funnel', funnel)],
  };
}
