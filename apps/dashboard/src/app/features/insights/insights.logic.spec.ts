import { describe, expect, it } from 'vitest';
import { annotationIndex, dayInZone, dayStartIso, buildQuery, DEFAULT_DRAFT, emptySeries, toChartSeries, trendLink, trendsError } from './insights.logic';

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
  it('names the series in the language of the page, never with a label that belongs to another query', () => {
    const t = (k: string) => `<${k}>`;
    const r = (label: string, breakdown?: string) => ({ interval: 'day', buckets: [], series: [{ id: 'A', label, ...(breakdown === undefined ? {} : { breakdown }), data: [1], total: 1 }] }) as never;
    const name = (label: string, series: object, breakdown?: string) => toChartSeries(r(label, breakdown), 'prev', { t, series: [{ id: 'A', ...series }] as never })[0].name;
    expect(name('$pageview', { event: '$pageview' })).toBe('<overview.pageviews>');
    expect(name('$pageview (unique)', { event: '$pageview', math: 'unique' }, '(none)')).toBe('<overview.pageviews> (<insights.math.unique>) · <insights.none>');
    expect(name('order (avg amount)', { event: 'order', math: 'avg', property: 'amount' }, 'FR')).toBe('order (<insights.math.avg>, amount) · FR');
    expect(name('Sales', { event: 'order', label: 'Sales' })).toBe('Sales');
    expect(name('old', { event: 'new' })).toBe('old'); // the result of the previous query is still on screen
    expect(trendsError(t, 'Invalid formula "(A": missing closing parenthesis')).toBe('<insights.badFormula>');
    expect(trendsError(t, 'Something else')).toBe('Something else');
    expect(trendsError(t, null)).toBeNull();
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
  it('drops an annotation after the end of the last bucket, and keeps those inside it', () => {
    const days = ['2026-10-20T00:00:00', '2026-10-21T00:00:00', '2026-10-22T00:00:00'];
    expect(annotationIndex(days, '2026-10-22T23:59:59Z')).toBe(2);
    expect(annotationIndex(days, '2026-10-23T00:00:00Z')).toBeNull(); // the next day: not on the last bar
    expect(annotationIndex(days, '2027-01-01T00:00:00Z')).toBeNull();
    expect(annotationIndex(days, '2026-10-20T00:00:00Z')).toBe(0); // exactly at the first bucket
    expect(annotationIndex(days, '2026-10-19T23:59:59Z')).toBeNull();
    const hours = ['2026-10-22T10:00:00', '2026-10-22T11:00:00'];
    expect(annotationIndex(hours, '2026-10-22T11:59:00Z', 'UTC', 'hour')).toBe(1);
    expect(annotationIndex(hours, '2026-10-22T12:00:00Z', 'UTC', 'hour')).toBeNull();
    expect(annotationIndex(['2026-10-12', '2026-10-19'], '2026-10-25T23:00:00Z', 'UTC', 'week')).toBe(1);
    expect(annotationIndex(['2026-10-12', '2026-10-19'], '2026-10-26T00:00:00Z', 'UTC', 'week')).toBeNull();
    expect(annotationIndex(['2026-10-20'], '2026-10-20T12:00:00Z')).toBe(0); // single bucket: a day long by default
    expect(annotationIndex(['2026-10-20'], '2026-10-21T00:00:00Z')).toBeNull();
    expect(annotationIndex([], '2026-10-20T00:00:00Z')).toBeNull();
  });
  it('stamps a note with the start of its day in the project zone, so it lands on that day whatever the zone', () => {
    expect(dayStartIso('2026-11-24', 'UTC')).toBe('2026-11-24T00:00:00.000Z');
    expect(dayStartIso('2026-11-24', 'Europe/Paris')).toBe('2026-11-23T23:00:00.000Z');
    expect(dayStartIso('2026-11-24', 'America/New_York')).toBe('2026-11-24T05:00:00.000Z');
    expect(dayStartIso('2026-03-29', 'Europe/Paris')).toBe('2026-03-28T23:00:00.000Z'); // the day the clocks change
    expect(dayStartIso('2026-10-25', 'Europe/Paris')).toBe('2026-10-24T22:00:00.000Z');
    expect(dayStartIso('2026-11-24', 'Pacific/Auckland')).toBe('2026-11-23T11:00:00.000Z');
    expect(dayStartIso('nope', 'UTC')).toBeNull();
    expect(dayStartIso('', 'UTC')).toBeNull();
    for (const tz of ['UTC', 'Europe/Paris', 'America/New_York', 'Pacific/Auckland', 'Asia/Kolkata']) {
      const b = ['2026-11-23T00:00:00', '2026-11-24T00:00:00', '2026-11-25T00:00:00'];
      expect([tz, annotationIndex(b, dayStartIso('2026-11-24', tz)!, tz, 'day')]).toEqual([tz, 1]);
      expect([tz, dayInZone(dayStartIso('2026-11-24', tz)!, tz)]).toEqual([tz, '2026-11-24']);
    }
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
