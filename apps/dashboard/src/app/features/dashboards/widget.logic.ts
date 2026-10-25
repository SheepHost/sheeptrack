import { FunnelQuery, RetentionQuery, TrendsQuery, Widget } from '../../core/api-analytics';
import { UNIT_SECONDS, FunnelDraft, WindowUnit } from '../funnels/funnels.logic';
import { InsightDraft, emptySeries } from '../insights/insights.logic';
import { RetentionDraft } from '../retention/retention.logic';

export const WIDGET_ROUTE: Record<Widget['type'], { path: string; tab?: string }> = {
  trends: { path: '/dashboards/insights' }, funnel: { path: '/funnels' }, retention: { path: '/retention' }, paths: { path: '/paths' },
  lifecycle: { path: '/paths', tab: 'lifecycle' }, stickiness: { path: '/paths', tab: 'stickiness' }, correlation: { path: '/paths', tab: 'correlation' },
  attribution: { path: '/paths', tab: 'attribution' }, web: { path: '/overview' },
};

export function trendsToDraft(q: TrendsQuery): InsightDraft {
  return {
    series: q.series.map((s) => ({ ...emptySeries(), event: s.event, math: s.math ?? 'total', property: s.property ?? '', properties: s.properties ?? [] })),
    formula: q.formula ?? '', interval: q.interval, breakdown: q.breakdown?.property ?? '', compare: !!q.compare, chart: 'line',
  };
}

/** Picks the largest unit that divides the window exactly (1209600 s -> 14 days). */
export function funnelToDraft(q: FunnelQuery): FunnelDraft {
  const w = q.windowSeconds ?? 14 * 86400;
  const unit = (['day', 'hour', 'minute'] as WindowUnit[]).find((u) => w % UNIT_SECONDS[u] === 0) ?? 'minute';
  return {
    steps: q.steps.map((s) => ({ event: s.event, optional: s.optional, properties: s.properties })),
    windowValue: Math.max(1, Math.round(w / UNIT_SECONDS[unit])), windowUnit: unit, order: q.order ?? 'strict', breakdown: q.breakdown?.property ?? '', compare: !!q.compare,
  };
}

export const retentionToDraft = (q: RetentionQuery): RetentionDraft => ({
  startEvent: q.startEvent, returnEvent: q.returnEvent, period: q.period, periods: q.periods ?? 8, startProperties: q.startProperties ?? [],
});

/** Query-string (`q`, `tab`) that reopens a widget in its analysis view; unknown types just open the view. */
export function widgetQuery(w: Widget): Record<string, string> {
  const r = WIDGET_ROUTE[w.type], p = w.params;
  const out: Record<string, string> = r.tab ? { tab: r.tab } : {};
  if (w.type === 'trends') out['q'] = JSON.stringify(trendsToDraft(p as unknown as TrendsQuery));
  else if (w.type === 'funnel') out['q'] = JSON.stringify(funnelToDraft(p as unknown as FunnelQuery));
  else if (w.type === 'retention') out['q'] = JSON.stringify(retentionToDraft(p as unknown as RetentionQuery));
  return out;
}

/** Moves item `i` by `by` positions (no-op at the ends). */
export function moveItem<T>(a: T[], i: number, by: number): T[] {
  const j = i + by;
  if (j < 0 || j >= a.length) return a;
  const c = [...a];
  [c[i], c[j]] = [c[j], c[i]];
  return c;
}
