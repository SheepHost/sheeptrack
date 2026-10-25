import { describe, expect, it } from 'vitest';
import { bucketLabel, cleanFilters, duration, pct } from './analysis';
import { barPath, seriesColor } from './series-chart';

describe('analytics-shared', () => {
  it('formats durations and percentages', () => {
    expect(duration(null)).toBe('-');
    expect(duration(30)).toBe('30 s');
    expect(duration(7200)).toMatch(/^2[.,]0 h$/);
    expect(pct(0.1234)).toMatch(/^12[.,]3%$/);
    expect(pct(null)).toBe('-');
  });
  it('drops filters without a key', () => {
    expect(cleanFilters([{ key: ' ', op: 'eq' }])).toBeUndefined();
    expect(cleanFilters([{ key: 'a', op: 'eq', value: 1 }])).toHaveLength(1);
  });
  it('rotates the palette from the view accent without cycling data order', () => {
    expect(seriesColor(0, 4)).toBe('var(--series-4)');
    expect(seriesColor(3, 4)).toBe('var(--series-1)');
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
