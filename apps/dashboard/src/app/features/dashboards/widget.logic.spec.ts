import { describe, expect, it } from 'vitest';
import { funnelToDraft, moveItem, starterDashboard, trendsToDraft, widgetQuery } from './widget.logic';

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
