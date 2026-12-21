import { describe, expect, it } from 'vitest';
import type { Widget } from '../../core/api-analytics';
import { widgetParams } from '../insights/insights.logic';
import { funnelToDraft, moveItem, retentionToDraft, starterDashboard, trendsToDraft, widgetQuery, widgetRoute, withToolbar } from './widget.logic';

describe('widget.logic', () => {
  it('converts a funnel window back to the largest exact unit', () => {
    expect(funnelToDraft({ steps: [{ event: 'a' }, { event: 'b' }], windowSeconds: 14 * 86400 })).toMatchObject({ windowValue: 14, windowUnit: 'day' });
    expect(funnelToDraft({ steps: [{ event: 'a' }, { event: 'b' }], windowSeconds: 5400 })).toMatchObject({ windowValue: 90, windowUnit: 'minute' });
  });
  it('rebuilds an insight draft', () => {
    const d = trendsToDraft({ interval: 'week', series: [{ id: 'A', event: 'x', math: 'sum', property: 'v' }], formula: 'A*2' });
    expect(d).toMatchObject({ interval: 'week', formula: 'A*2', series: [{ event: 'x', math: 'sum', property: 'v' }] });
  });
  it('builds reopen links with the tab for sub-views', () => {
    expect(widgetQuery({ title: 't', type: 'lifecycle', params: {} })).toEqual({ tab: 'lifecycle' });
    expect(JSON.parse(widgetQuery({ title: 't', type: 'retention', params: { startEvent: 'a', returnEvent: 'b', period: 'day' } })['q']).startEvent).toBe('a');
  });
  it('moves items within bounds only', () => {
    expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(moveItem([1, 2, 3], 0, -1)).toBeNull();
    expect(moveItem([1, 2, 3], 2, 1)).toBeNull();
    expect(moveItem([1, 2, 3], 1, 0)).toBeNull();
    expect(moveItem([1, 2, 3], 5, -1)).toBeNull();
    expect(moveItem([], 0, 1)).toBeNull();
    expect(moveItem([1, 2, 3], 2, -1)).toEqual([1, 3, 2]);
  });

  it('builds the starter dashboard: visitors, top pages, page view -> key event funnel, all on a rolling 30 days', () => {
    const d = starterDashboard((k) => k);
    expect(d.name).toBe('dashboards.starter');
    expect(d.widgets.map((w) => w.type)).toEqual(['trends', 'trends', 'funnel']);
    expect(d.widgets.map((w) => (w.params['filters'] as { lastDays: number }).lastDays)).toEqual([30, 30, 30]);
    expect(widgetQuery(d.widgets[2])['q']).toContain('$pageview'); // reopens in Funnels with its steps
  });
});

describe('widget.logic with params this version cannot read', () => {
  const w = (type: string, params: unknown) => ({ title: 't', type, params }) as unknown as Widget;
  it('does not throw when a list or a number is missing', () => {
    expect(() => trendsToDraft({} as never)).not.toThrow();
    expect(trendsToDraft({} as never).series).toEqual([]);
    expect(funnelToDraft({} as never).steps).toEqual([]);
    expect(funnelToDraft({ steps: [], windowSeconds: Number.NaN } as never)).toMatchObject({ windowValue: 14, windowUnit: 'day' });
    expect(funnelToDraft({ steps: [], windowSeconds: 0 } as never)).toMatchObject({ windowValue: 14, windowUnit: 'day' });
    expect(retentionToDraft({} as never)).toMatchObject({ startEvent: '', returnEvent: '', period: 'day', periods: 8, startProperties: [] });
  });
  it('widgetQuery keeps the dashboard alive on params without series / steps, null params, or an unknown widget type', () => {
    expect(() => widgetQuery(w('trends', {}))).not.toThrow();
    expect(() => widgetQuery(w('funnel', { windowSeconds: 60 }))).not.toThrow();
    expect(() => widgetQuery(w('funnel', null))).not.toThrow();
    expect(() => widgetQuery(w('trends', null))).not.toThrow();
    expect(() => widgetQuery(w('retention', 'text'))).not.toThrow();
    expect(widgetQuery(w('trends', { series: [null] }))).toEqual({}); // an unreadable element: the link opens the view without a query
    expect(widgetQuery(w('funnel', { steps: [null, { event: 'a' }] }))).toEqual({});
    expect(widgetQuery(w('from-the-future', { a: 1 }))).toEqual({});
    expect(widgetRoute(w('from-the-future', {}))).toEqual({ path: '/dashboards' });
    expect(widgetRoute(w('trends', {}))).toEqual({ path: '/trends' });
  });
});

describe('withToolbar', () => {
  const saved = { interval: 'day', filters: { lastDays: 30, environment: 'prod', appVersion: '1', properties: [{ key: 'plan', op: 'eq', value: 'pro' }], cohortIds: ['c1'] } };
  it('replaces the saved period, environment and version by the toolbar, and keeps what the widget filters on', () => {
    const p = withToolbar(saved, { lastDays: 7 }) as { interval: string; filters: object };
    expect(p.interval).toBe('day');
    expect(p.filters).toEqual({ lastDays: 7, properties: saved.filters.properties, cohortIds: ['c1'] }); // "all environments" and no version: the saved ones are gone
    expect(withToolbar(saved, { lastDays: 1, environment: 'dev' })['filters']).toMatchObject({ lastDays: 1, environment: 'dev' });
  });
  it('drops a frozen saved window for a relative or a custom one, never mixing the two', () => {
    const frozen = { filters: { dateFrom: '2026-10-01T00:00:00.000Z', dateTo: '2026-10-08T00:00:00.000Z' } };
    expect(withToolbar(frozen, { lastDays: 7 })['filters']).toEqual({ lastDays: 7 });
    expect(withToolbar(frozen, { lastHours: 1 })['filters']).toEqual({ lastHours: 1 });
    expect(withToolbar({ filters: { lastDays: 7 } }, { dateFrom: '2026-11-01T00:00:00.000Z', dateTo: '2026-11-03T00:00:00.000Z' })['filters']).toEqual({ dateFrom: '2026-11-01T00:00:00.000Z', dateTo: '2026-11-03T00:00:00.000Z' });
  });
  it('copes with params that have no filters, or a filters value that is not an object', () => {
    expect(withToolbar({}, { lastDays: 7 })).toEqual({ filters: { lastDays: 7 } });
    expect(withToolbar({ filters: null }, { lastDays: 7 })).toEqual({ filters: { lastDays: 7 } });
    expect(withToolbar({ filters: 'x' }, {})).toEqual({ filters: {} });
  });
  it('does not change what it is given', () => {
    const copy = JSON.stringify(saved);
    withToolbar(saved, { lastDays: 90 });
    expect(JSON.stringify(saved)).toBe(copy);
  });
});

describe('chart type of a trends widget', () => {
  const q = { interval: 'day' as const, series: [{ id: 'A', event: 'x' }] };
  it('is saved with the widget and read back; an older widget, or a type this version does not know, is a line', () => {
    expect(widgetParams(q, 'bar')).toEqual({ ...q, chart: 'bar' });
    expect(widgetParams(q, 'line')).toBe(q); // nothing to say: same params as before
    expect(widgetParams(null, 'bar')).toBeNull();
    expect(trendsToDraft({ ...q, chart: 'area' }).chart).toBe('area');
    expect(trendsToDraft(q).chart).toBe('line');
    expect(trendsToDraft({ ...q, chart: 'pie' as never }).chart).toBe('line');
  });
});
