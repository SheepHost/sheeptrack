import { describe, expect, it } from 'vitest';
import { normalizeDraft as funnel, DEFAULT_DRAFT as FUNNEL } from '../funnels/funnels.logic';
import { normalizeDraft as insight, DEFAULT_DRAFT as INSIGHT } from '../insights/insights.logic';
import { normalizeDraft as retention, DEFAULT_DRAFT as RETENTION } from '../retention/retention.logic';
import { oneOf, sanitizeFilters, text } from './analysis';

describe('draft helpers', () => {
  it('oneOf keeps a known value and replaces anything else', () => {
    expect(oneOf('b', ['a', 'b'] as const, 'a')).toBe('b');
    expect(oneOf('zz', ['a', 'b'] as const, 'a')).toBe('a');
    expect(oneOf(5, ['a', 'b'] as const, 'a')).toBe('a');
    expect(oneOf(undefined, ['a'] as const, 'a')).toBe('a');
  });
  it('text keeps strings only', () => { expect(text('x')).toBe('x'); expect(text(5)).toBe(''); expect(text(null, 'd')).toBe('d'); });
  it('sanitizeFilters drops non-objects, empty keys types and unknown operators', () => {
    expect(sanitizeFilters('x')).toEqual([]);
    expect(sanitizeFilters([5, null, [], { key: 1, op: 'eq' }, { key: 'k', op: 'zz' }, { key: 'k', op: 'eq', value: 'v' }])).toEqual([{ key: 'k', op: 'eq', value: 'v' }]);
  });
});

describe('normalizeDraft', () => {
  it('funnel: keeps usable steps, at most 10, known unit and order', () => {
    const d = funnel({ ...FUNNEL, steps: [{ event: 5 }, null, { event: 'a', optional: 'yes', properties: [5] }, { event: 'b' }] as never, windowUnit: 'zz' as never, order: 'zz' as never });
    expect(d.steps).toEqual([{ event: '' }, { event: 'a', properties: [] }, { event: 'b' }]);
    expect([d.windowUnit, d.order]).toEqual(['day', 'strict']);
    expect(funnel({ ...FUNNEL, steps: Array.from({ length: 12 }, () => ({ event: 'e' })) }).steps).toHaveLength(10);
    expect(funnel({ ...FUNNEL, steps: [null, 3] as never }).steps).toEqual(FUNNEL.steps);
    expect(funnel({ ...FUNNEL, steps: [] }).steps).toEqual(FUNNEL.steps);
  });
  it('insights: keeps usable series (at most 5), known math, interval and chart', () => {
    const d = insight({ ...INSIGHT, series: [null, { event: 5, math: 'zz', property: 5, properties: 'x' }, { event: 'a', math: 'sum', property: 'p', properties: [] }] as never, interval: 'zz' as never, chart: 'zz' as never });
    expect(d.series).toEqual([{ event: '', math: 'total', property: '', properties: [] }, { event: 'a', math: 'sum', property: 'p', properties: [] }]);
    expect([d.interval, d.chart]).toEqual(['day', 'line']);
    expect(insight({ ...INSIGHT, series: Array.from({ length: 8 }, () => ({ event: 'e', math: 'total', property: '', properties: [] })) }).series).toHaveLength(5);
    expect(insight({ ...INSIGHT, series: [] }).series).toEqual(INSIGHT.series);
  });
  it('retention: known period, filters list', () => {
    const d = retention({ ...RETENTION, period: 'zz' as never, startProperties: 'x' as never });
    expect([d.period, d.startProperties]).toEqual(['day', []]);
  });
});
