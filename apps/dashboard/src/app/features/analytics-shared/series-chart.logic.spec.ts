import { describe, expect, it } from 'vitest';
import { edgeLabel, areaPath, barPath, domainTicks, lerp, linePath, lonePoints, monotone, niceDomain, noteLabels, plotted, pointX, resample, runs, smoothPath } from './series-chart.logic';

describe('noteLabels', () => {
  it('writes on the right of the flag, or on the left near the edge', () => {
    expect(noteLabels([{ x: 100, text: 'Launch' }], 44, 600)).toEqual([{ x: 108, anchor: 'start', text: 'Launch' }]);
    expect(noteLabels([{ x: 590, text: 'Launch' }], 44, 600)).toEqual([{ x: 582, anchor: 'end', text: 'Launch' }]);
  });
  it('drops the text of a note without room, never overlapping a neighbour', () => {
    expect(noteLabels([{ x: 100, text: 'New payment page' }, { x: 120, text: 'Fix' }], 44, 600)).toEqual([{ x: 128, anchor: 'start', text: 'Fix' }]);
    expect(noteLabels([{ x: 60, text: 'New payment page' }], 44, 100)).toEqual([]);
    expect(noteLabels([{ x: 100, text: 'One' }, { x: 100, text: 'Two' }], 44, 600).map((l) => l.anchor)).toEqual(['end', 'start']);
  });
  it('cuts a long text between characters and ignores an empty one', () => {
    const [l] = noteLabels([{ x: 50, text: '🐑'.repeat(40) }], 44, 600);
    expect(Array.from(l.text)).toHaveLength(30);
    expect(l.text.endsWith('…')).toBe(true);
    expect(noteLabels([{ x: 50, text: '  ' }], 44, 600)).toEqual([]);
  });
});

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

describe('smooth curves', () => {
  /** Every number of a path, as [x, y] pairs (moves, line ends, control points and curve ends alike). */
  const pairs = (d: string) => { const n = d.match(/-?[\d.]+/g)!.map(Number); return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]); };

  it('keeps a lone point as a bare move, two points as a straight segment', () => {
    expect(monotone([])).toBe('');
    expect(monotone([{ x: 0, y: 5 }])).toBe('M0.0 5.0');
    expect(monotone([{ x: 0, y: 5 }, { x: 10, y: 8 }])).toBe('M0.0 5.0L10.0 8.0');
  });
  it('never overshoots: control points stay within the values, a flat stretch stays flat', () => {
    const r = [{ x: 0, y: 10 }, { x: 10, y: 90 }, { x: 20, y: 90 }, { x: 30, y: 10 }, { x: 40, y: 50 }];
    const ys = pairs(monotone(r)).map((p) => p[1]);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(10); expect(Math.max(...ys)).toBeLessThanOrEqual(90);
    expect(monotone(r)).toContain('C13.3 90.0 16.7 90.0 20.0 90.0'); // the plateau between the two 90s
  });
  it('breaks at gaps like the straight line, and curves the area the same way', () => {
    const rs = runs([0, 10, 20, 30, 40], [5, Number.NaN, 7, 8, 6]);
    expect(smoothPath(rs).split('M').length - 1).toBe(2);
    expect(smoothPath(rs).startsWith('M0.0 5.0M20.0 7.0C')).toBe(true);
    expect(areaPath(rs, 100, true)).toBe(`${monotone(rs[1])}L40.0 100.0L20.0 100.0Z`);
    expect(areaPath(rs, 100)).toBe(areaPath(rs, 100, false)); // straight by default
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

describe('axis labels at the edges', () => {
  it('stay inside the chart: anchored to the edge when half of the text would stick out, centred otherwise', () => {
    expect(edgeLabel(588, '21 déc., 23:00', 600)).toEqual({ x: 600, anchor: 'end' });
    expect(edgeLabel(44, '21 déc., 23:00', 600)).toEqual({ x: 0, anchor: 'start' });
    expect(edgeLabel(44, '15 déc.', 600)).toEqual({ x: 44, anchor: 'middle' });
    expect(edgeLabel(300, '21 déc., 23:00', 600)).toEqual({ x: 300, anchor: 'middle' });
  });
});
