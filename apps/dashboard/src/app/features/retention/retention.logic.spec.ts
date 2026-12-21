import { describe, expect, it } from 'vitest';
import { average, buildQuery, columnLabel, DEFAULT_DRAFT, intensity, knownColumns } from './retention.logic';

describe('retention.logic', () => {
  it('weights the average by cohort size and skips unknown cells', () => {
    const c = [{ date: 'a', size: 100, retained: [10, 5], rates: [] }, { date: 'b', size: 300, retained: [30, null], rates: [] }];
    expect(average(c, 2)).toEqual([40 / 400, 5 / 100]);
    expect(average([], 1)).toEqual([null]);
  });
  it('scales intensity to the max rate', () => {
    expect(intensity(null, 0.5)).toBe(0);
    expect(intensity(0.5, 0.5)).toBe(90);
    expect(intensity(0.25, 0.5)).toBe(50);
  });
  it('requires both events and clamps periods', () => {
    expect(buildQuery({ ...DEFAULT_DRAFT, returnEvent: ' ' }, {})).toBeNull();
    expect(buildQuery({ ...DEFAULT_DRAFT, periods: 99 }, {})?.periods).toBe(52);
  });
});

describe('retention periods edge cases', () => {
  const periods = (n: number) => buildQuery({ ...DEFAULT_DRAFT, periods: n }, {})!.periods;
  it('is a whole number between 1 and 52, whatever the draft holds', () => {
    expect(periods(Number.NaN)).toBe(8); // NaN used to go out as null
    expect(periods(4.6)).toBe(5);
    expect(periods(0)).toBe(1);
    expect(periods(-5)).toBe(1);
    expect(periods(1)).toBe(1);
    expect(periods(52)).toBe(52);
    expect(periods(53)).toBe(52);
    expect(periods('12' as never)).toBe(12);
    expect(periods('abc' as never)).toBe(8);
  });
});

describe('retention columns', () => {
  it('stop at the last one a cohort has reached; a real 0 % and a gap before it are kept', () => {
    expect(knownColumns([1, 0.4, null, null])).toBe(2);
    expect(knownColumns([1, null, 0, null])).toBe(3);
    expect(knownColumns([1, 0.5])).toBe(2);
    expect(knownColumns([null])).toBe(0);
  });
  it('are named in the language of the page', () => {
    const t = (k: string, p?: Record<string, string | number>) => `${k}:${p!['n']}`;
    expect([columnLabel(t, 'day', 3), columnLabel(t, 'week', 0)]).toEqual(['retention.day:3', 'retention.week:0']);
  });
});
