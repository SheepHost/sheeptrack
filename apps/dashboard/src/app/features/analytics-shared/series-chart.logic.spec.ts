import { describe, expect, it } from 'vitest';
import { areaPath, barPath, domainTicks, lerp, linePath, lonePoints, niceDomain, plotted, pointX, resample, runs } from './series-chart.logic';

describe('niceDomain', () => {
  it('keeps the old axis for positive values and gives an empty series a 0..1 axis', () => {
    expect(niceDomain([0, 30, 100])).toEqual({ lo: 0, hi: 100, step: 50 });
    expect(niceDomain([])).toEqual({ lo: 0, hi: 1, step: 1 });
    expect(niceDomain([0, 0])).toEqual({ lo: 0, hi: 1, step: 1 });
    expect(niceDomain([Number.NaN, Number.NaN])).toEqual({ lo: 0, hi: 1, step: 1 });
  });
  it('extends below zero for negative values, and for all-negative series', () => {
    const d = niceDomain([-30, 10, 60]);
    expect(d.lo).toBeLessThanOrEqual(-30); expect(d.hi).toBeGreaterThanOrEqual(60); expect(d.lo % d.step).toBeCloseTo(0);
    const n = niceDomain([-5, -1]);
    expect(n.hi).toBe(0); expect(n.lo).toBeLessThanOrEqual(-5);
    expect(domainTicks(n)).toContain(0);
  });
  it('ignores gaps and keeps fractions clean', () => {
    expect(niceDomain([Number.NaN, 2, Number.NaN]).hi).toBeGreaterThanOrEqual(2);
    expect(domainTicks(niceDomain([0.1, 0.3]))).toEqual([0, 0.1, 0.2, 0.3, 0.4].slice(0, domainTicks(niceDomain([0.1, 0.3])).length));
  });
});

describe('gaps and single points', () => {
  it('turns null and non-finite values into gaps, not zeros', () => {
    expect([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, 3].map(plotted).map((v) => (Number.isNaN(v) ? 'gap' : v))).toEqual(['gap', 'gap', 'gap', 'gap', 0, 3]);
  });
  it('breaks the line at a gap, and draws a one-point run as a dot', () => {
    const rs = runs([0, 10, 20, 30, 40], [5, Number.NaN, 7, 8, Number.NaN]);
    expect(rs.map((r) => r.length)).toEqual([1, 2]);
    expect(linePath(rs)).toBe('M0.0 5.0M20.0 7.0L30.0 8.0');
    expect(lonePoints(rs)).toEqual([{ x: 0, y: 5 }]);
    expect(areaPath(rs, 100)).toBe('M20.0 7.0L30.0 8.0L30.0 100.0L20.0 100.0Z'); // a lone point has no area
  });
  it('handles an all-gap series and a single value', () => {
    expect(runs([0, 1], [Number.NaN, Number.NaN])).toEqual([]);
    expect(linePath([])).toBe('');
    expect(lonePoints(runs([0], [4]))).toEqual([{ x: 0, y: 4 }]);
  });
  it('puts a lone point in the middle of the plot, bars in the middle of their band', () => {
    expect(pointX(0, 1, 44, 600, false)).toBe(344);
    expect(pointX(0, 3, 44, 600, false)).toBe(44);
    expect(pointX(2, 3, 44, 600, false)).toBe(644);
    expect(pointX(0, 2, 0, 100, true)).toBe(25);
  });
  it('tweens a gap by jumping to the target', () => {
    expect(lerp(Number.NaN, 4, 0.2)).toBe(4);
    expect(lerp(4, Number.NaN, 0.2)).toBeNaN();
    expect(lerp(0, 10, 0.5)).toBe(5);
    expect(resample([], 3)).toEqual([0, 0, 0]);
  });
});

describe('barPath', () => {
  it('draws up from the zero line, down for a negative value, and nothing without height', () => {
    expect(barPath(10, 50, 20, 100)).toBe('M10 100V54Q10 50 14 50H26Q30 50 30 54V100Z');
    expect(barPath(10, 150, 20, 100)).toBe('M10 100V146Q10 150 14 150H26Q30 150 30 146V100Z');
    expect(barPath(10, 100, 20, 100)).toBe('');
    expect(barPath(10, Number.NaN, 20, 100)).toBe('');
  });
});
