import { describe, expect, it } from 'vitest';
import { FunnelGroup } from '../../core/api-analytics';
import { DEFAULT_DRAFT, barRows, buildQuery } from './funnels.logic';

const st = (index: number, count: number) => ({ index, event: 'e' + index, optional: false, count, reached: count, conversionFromPrevious: null, conversionFromFirst: 0, dropOff: 0, medianSecondsFromFirst: null });

describe('funnels.logic', () => {
  it('needs two named steps', () => {
    expect(buildQuery(DEFAULT_DRAFT, {})).toBeNull();
    expect(buildQuery({ ...DEFAULT_DRAFT, steps: [{ event: 'a' }, { event: 'b' }] }, {})?.windowSeconds).toBe(14 * 86400);
  });
  it('keeps optional only on middle steps and clamps the window to 90 days', () => {
    const q = buildQuery({ ...DEFAULT_DRAFT, windowValue: 999, steps: [{ event: 'a', optional: true }, { event: 'b', optional: true }, { event: 'c', optional: true }] }, {})!;
    expect(q.steps.map((s) => !!s.optional)).toEqual([false, true, false]);
    expect(q.windowSeconds).toBe(90 * 86400);
  });
  it('computes bar shares, drops and ghost', () => {
    const g = { steps: [st(1, 100), st(2, 40)] } as FunnelGroup, p = { steps: [st(1, 200), st(2, 100)] } as FunnelGroup;
    const rows = barRows(g, p);
    expect(rows[1]).toMatchObject({ width: 0.4, prevWidth: 1, dropped: 60, ghost: 0.5 });
  });
});
