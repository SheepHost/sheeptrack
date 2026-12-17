import { HttpException } from '@nestjs/common';
import type { AnalyticsService } from '@sheeptrack/server/analytics/analytics.service.js';
import { windowBounds, funnelWindowSeconds, isPercentCondition, type Definition, type Measure } from './alerts.logic.js';

/** The analyses' answers, as far as alerts read them (see apps/server/src/analytics/sql). */
interface TrendsOut { series: { total: number | null }[]; previous?: { series: { total: number | null }[] } }
interface FunnelOut { groups: { conversionRate: number | null }[]; previous?: { groups: { conversionRate: number | null }[] } }
interface WebOut { pageviews: number; visitors: number }

/** Why a value could not be read: the rule is wrong (`invalid_rule`), the analytics engine is busy or slow (`busy`), or something else failed. */
export class MeasureError extends Error {
  constructor(readonly code: 'invalid_rule' | 'busy' | 'failed', message: string) { super(message); }
}

function wrap(e: unknown): never {
  if (e instanceof MeasureError) throw e;
  if (e instanceof HttpException) {
    const s = e.getStatus();
    if (s === 400 || s === 404) throw new MeasureError('invalid_rule', e.message);
    if (s === 429 || s === 503 || s === 504 || s === 499) throw new MeasureError('busy', e.message);
  }
  throw new MeasureError('failed', e instanceof Error ? e.message : String(e));
}

/**
 * Current value of the metric (and, for the "drop / rise" conditions, the one of the window before it), through the same analyses the dashboard uses:
 * trends for events, errors and page views of a URL, the web analytics for visitors and all page views, the funnel for a conversion rate.
 * Everything is read with an explicit organization (no request is running) and explicit bounds taken from one `now`.
 */
export async function measure(analytics: AnalyticsService, orgId: string, projectId: string, d: Definition, now: Date): Promise<Measure> {
  const { from, to } = windowBounds(d.metric, d.window, now);
  const compare = isPercentCondition(d.condition);
  const filters = (f: Date, t: Date) => ({ dateFrom: f.toISOString(), dateTo: t.toISOString(), ...(d.environment ? { environment: d.environment } : {}) });
  try {
    switch (d.metric) {
      case 'event_count':
      case 'js_errors':
      case 'pageviews': {
        if (d.metric === 'pageviews' && !d.urlContains) return await webMeasure(analytics, orgId, projectId, 'pageviews', filters, from, to, compare);
        const event = d.metric === 'event_count' ? d.eventName! : d.metric === 'js_errors' ? '$error' : '$pageview';
        const series = { id: 'A', event, math: 'total', ...(d.metric === 'pageviews' ? { properties: [{ key: 'url', op: 'contains', value: d.urlContains }] } : {}) };
        const r = await analytics.run(projectId, 'trends', { interval: 'hour', series: [series], filters: filters(from, to), ...(compare ? { compare: true } : {}) }, orgId) as TrendsOut;
        return { value: r.series[0]?.total ?? 0, previous: compare ? r.previous?.series[0]?.total ?? 0 : null };
      }
      case 'unique_visitors':
        return await webMeasure(analytics, orgId, projectId, 'visitors', filters, from, to, compare);
      case 'funnel_conversion': {
        const f = d.funnel as { steps: unknown[]; windowSeconds?: number; order?: 'strict' | 'loose' };
        const q = { steps: f.steps, windowSeconds: funnelWindowSeconds(f.windowSeconds, d.window), ...(f.order ? { order: f.order } : {}), filters: filters(from, to), ...(compare ? { compare: true } : {}) };
        const r = await analytics.run(projectId, 'funnel', q, orgId) as FunnelOut;
        const pct = (x: number | null | undefined) => (x === null || x === undefined ? null : x * 100);
        return { value: pct(r.groups[0]?.conversionRate), previous: compare ? pct(r.previous?.groups[0]?.conversionRate) : null };
      }
    }
  } catch (e) { return wrap(e); }
}

async function webMeasure(
  analytics: AnalyticsService, orgId: string, projectId: string, field: 'pageviews' | 'visitors',
  filters: (f: Date, t: Date) => object, from: Date, to: Date, compare: boolean,
): Promise<Measure> {
  const read = async (f: Date, t: Date) => ((await analytics.run(projectId, 'web', { filters: filters(f, t) }, orgId)) as WebOut)[field];
  const span = to.getTime() - from.getTime();
  const [value, previous] = await Promise.all([read(from, to), compare ? read(new Date(from.getTime() - span), from) : Promise.resolve(null)]);
  return { value, previous };
}
