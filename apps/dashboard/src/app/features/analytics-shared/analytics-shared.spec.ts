import { describe, expect, it } from 'vitest';
import { bucketLabel, cleanFilters } from './analysis';
import { barPath, seriesColor } from './series-chart';

describe('analytics-shared', () => {
  it('drops filters without a key', () => {
    expect(cleanFilters([{ key: ' ', op: 'eq' }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'eq', value: 1 }])).toHaveLength(1);
  });

  it('drops a comparison with no number yet and an empty `in`, keeps the complete ones', () => {
    expect(cleanFilters([{ key: 'a', op: 'gt', value: '' }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'lte', value: 'abc' }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'gte' }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'in', value: [] }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'gt', value: 0 }, { key: 'b', op: 'lt', value: '2.5' }, { key: 'c', op: 'in', value: ['x'] }, { key: 'd', op: 'set' }, { key: 'e', op: 'eq', value: '' }])).toHaveLength(5);
  });
  it('starts every chart on the accent (series-1) and keeps the palette order', () => {
    expect(seriesColor(0)).toBe('var(--series-1)');
    expect(seriesColor(1)).toBe('var(--series-2)');
    expect(seriesColor(5)).toBe('var(--series-6)');
    expect(seriesColor(6)).toBe('var(--series-1)');
  });
  it('anchors bars on the baseline and clamps the radius', () => {
    expect(barPath(10, 50, 20, 100)).toBe('M10 100V54Q10 50 14 50H26Q30 50 30 54V100Z');
    expect(barPath(10, 99, 20, 100)).toContain('V100'); // 1px tall bar: radius shrinks to 1
    expect(barPath(10, 100, 20, 100)).toBe('');
  });
  it('labels buckets by interval', () => {
    expect(bucketLabel('2026-10-22T00:00:00', 'day', 'en')).toMatch(/Oct/);
    expect(bucketLabel('2026-10-22T13:00:00', 'hour', 'en')).toMatch(/1:00|13:00/);
  });
});
