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
  it('compares an annotation instant with the buckets in the project zone, not the browser zone', () => {
    const b = ['2026-11-23T00:00:00', '2026-11-24T00:00:00'];
    // 01:00Z on the 24th is still the 23rd in New York (20:00), and already the 24th in Paris (02:00)
    expect(annotationIndex(b, '2026-11-24T01:00:00Z', 'America/New_York')).toBe(0);
    expect(annotationIndex(b, '2026-11-24T01:00:00Z', 'Europe/Paris')).toBe(1);
    expect(annotationIndex(b, '2026-11-24T01:00:00Z')).toBe(1);
    expect(annotationIndex(b, 'not a date')).toBeNull();
    expect(annotationIndex(['2026-11-23', '2026-11-24'], '2026-11-24T10:00:00Z', 'UTC')).toBe(1);
  });
  it('keeps the server total of a series (not the sum of its buckets) and drops a hidden formula', () => {
    const r = { interval: 'day', buckets: [], series: [{ id: 'A', label: 'visitors', data: [3, 3, 3], total: 3 }] } as never;
    expect(toChartSeries(r, 'prev')[0].total).toBe(3);
    const d = { ...DEFAULT_DRAFT, formula: 'B/A' };
    expect(buildQuery({ ...d, series: [{ ...emptySeries(), event: 'a' }] }, {})!.formula).toBeUndefined();
  });

  it('links a trend of one event', () => {
    expect(JSON.parse(trendLink('signup'))).toEqual({ series: [{ event: 'signup', math: 'total', property: '', properties: [] }] });
  });
});
