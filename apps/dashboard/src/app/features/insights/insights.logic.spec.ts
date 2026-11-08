import { describe, expect, it } from 'vitest';
import { annotationIndex, buildQuery, DEFAULT_DRAFT, emptySeries, toChartSeries, trendLink } from './insights.logic';

describe('insights.logic', () => {
  it('reassigns letters, drops empty rows and requires a property for sum', () => {
    const d = { ...DEFAULT_DRAFT, series: [emptySeries(), { ...emptySeries(), event: 'a' }, { ...emptySeries(), event: 'b', math: 'sum' as const }, { ...emptySeries(), event: 'c', math: 'sum' as const, property: 'value' }], formula: 'b/a' };
    const q = buildQuery(d, {})!;
    expect(q.series.map((s) => [s.id, s.event])).toEqual([['A', 'a'], ['B', 'c']]);
    expect(q.series[1].property).toBe('value');
    expect(q.formula).toBe('B/A');
    expect(buildQuery({ ...d, breakdown: 'country' }, {})!.formula).toBeUndefined();
    expect(buildQuery({ ...DEFAULT_DRAFT, series: [emptySeries()] }, {})).toBeNull();
  });
  it('names breakdown and previous series', () => {
    const r = { interval: 'day', buckets: [], series: [{ id: 'A', label: 'x', breakdown: 'FR', data: [1], total: 1 }], previous: { buckets: [], series: [{ id: 'A', label: 'x', breakdown: 'FR', data: [2], total: 2 }] } } as never;
    expect(toChartSeries(r, 'prev').map((s) => s.name)).toEqual(['x · FR', 'x · FR (prev)']);
  });
  it('places annotations in the bucket that contains them', () => {
    const b = ['2026-10-20T00:00:00', '2026-10-21T00:00:00', '2026-10-22T00:00:00'];
    expect(annotationIndex(b, '2026-10-21T13:00:00')).toBe(1);
    expect(annotationIndex(b, '2026-10-19T13:00:00')).toBeNull();
  });

  it('links a trend of one event', () => {
    expect(JSON.parse(trendLink('signup'))).toEqual({ series: [{ event: 'signup', math: 'total', property: '', properties: [] }] });
  });
});
