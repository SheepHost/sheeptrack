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
  const ctx: ReadCtx = {
    analytics, orgId, projectId, d, from, to, compare: isPercentCondition(d.condition),
    filters: (f, t) => ({ dateFrom: f.toISOString(), dateTo: t.toISOString(), ...(d.environment ? { environment: d.environment } : {}) }),
  };
  try {
    switch (d.metric) {
      case 'event_count':
      case 'js_errors':
      case 'pageviews':
        if (d.metric === 'pageviews' && !d.urlContains) return await webMeasure(ctx, 'pageviews');
        return await trendsMeasure(ctx);
      case 'unique_visitors':
        return await webMeasure(ctx, 'visitors');
      case 'funnel_conversion':
        return await funnelMeasure(ctx);
    }
  } catch (e) { return wrap(e); }
}

/** What every reading needs: where to ask, which rule, the window bounds and the filters of the analyses. */
interface ReadCtx {
  analytics: AnalyticsService; orgId: string; projectId: string; d: Definition;
  from: Date; to: Date; compare: boolean;
  filters: (f: Date, t: Date) => object;
}

/** The event a metric counts in the trends analysis. */
function eventOf(d: Definition): string {
  if (d.metric === 'event_count') return d.eventName!;
  return d.metric === 'js_errors' ? '$error' : '$pageview';
}

async function trendsMeasure(ctx: ReadCtx): Promise<Measure> {
  const { analytics, orgId, projectId, d, from, to, compare } = ctx;
  const series = { id: 'A', event: eventOf(d), math: 'total', ...(d.metric === 'pageviews' ? { properties: [{ key: 'url', op: 'contains', value: d.urlContains }] } : {}) };
  const r = await analytics.run(projectId, 'trends', { interval: 'hour', series: [series], filters: ctx.filters(from, to), ...(compare ? { compare: true } : {}) }, orgId) as TrendsOut;
  return { value: r.series[0]?.total ?? 0, previous: compare ? r.previous?.series[0]?.total ?? 0 : null };
}

async function funnelMeasure(ctx: ReadCtx): Promise<Measure> {
  const { analytics, orgId, projectId, d, from, to, compare } = ctx;
  const f = d.funnel as { steps: unknown[]; windowSeconds?: number; order?: 'strict' | 'loose' };
  const q = { steps: f.steps, windowSeconds: funnelWindowSeconds(f.windowSeconds, d.window), ...(f.order ? { order: f.order } : {}), filters: ctx.filters(from, to), ...(compare ? { compare: true } : {}) };
  const r = await analytics.run(projectId, 'funnel', q, orgId, { revenue: false }) as FunnelOut;
  const pct = (x: number | null | undefined) => (x === null || x === undefined ? null : x * 100);
  return { value: pct(r.groups[0]?.conversionRate), previous: compare ? pct(r.previous?.groups[0]?.conversionRate) : null };
}

async function webMeasure(ctx: ReadCtx, field: 'pageviews' | 'visitors'): Promise<Measure> {
  const { analytics, orgId, projectId, from, to, compare } = ctx;
  const read = async (f: Date, t: Date) => ((await analytics.run(projectId, 'web', { filters: ctx.filters(f, t) }, orgId)) as WebOut)[field];
  const span = to.getTime() - from.getTime();
  const [value, previous] = await Promise.all([read(from, to), compare ? read(new Date(from.getTime() - span), from) : Promise.resolve(null)]);
  return { value, previous };
}
