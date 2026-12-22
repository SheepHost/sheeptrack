import { describe, expect, it } from 'vitest';
import { FunnelGroup } from '../../core/api-analytics';
import { clampWindow, moveOpen, normalizeDraft, barRows, buildQuery, DEFAULT_DRAFT, funnelLink, stepUrl, withStepUrl, droppedBody } from './funnels.logic';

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

  it('edits the URL of a page-view step as its first "url contains" filter, keeping the other filters', () => {
    const other = { key: 'browser', op: 'eq' as const, value: 'Firefox' };
    const s = withStepUrl({ event: '$pageview', properties: [other] }, ' /pricing ');
    expect(s.properties).toEqual([{ key: 'url', op: 'contains', value: '/pricing' }, other]);
    expect(stepUrl(s)).toBe('/pricing');
    expect(withStepUrl(s, '').properties).toEqual([other]);
  });

  it('links a funnel from a page view to an event, or from a page alone', () => {
    expect(JSON.parse(funnelLink('signup')).steps).toEqual([{ event: '$pageview', properties: [] }, { event: 'signup' }]);
    expect(JSON.parse(funnelLink('$pageview', '/pricing')).steps).toEqual([{ event: '$pageview', properties: [{ key: 'url', op: 'contains', value: '/pricing' }] }, { event: '' }]);
  });
});

describe('funnel window edge cases', () => {
  const draft = (windowValue: number, windowUnit: string = 'day') => ({ ...DEFAULT_DRAFT, steps: [{ event: 'a' }, { event: 'b' }], windowValue, windowUnit }) as never;
  const secs = (v: number, unit?: string) => buildQuery(draft(v, unit), {})!.windowSeconds;
  it('always sends a whole number of seconds between 1 s and 90 days', () => {
    expect(secs(Number.NaN)).toBe(14 * 86400); // NaN used to go out as null
    expect(secs(Number.POSITIVE_INFINITY)).toBe(14 * 86400);
    expect(secs(0.5, 'minute')).toBe(30);
    expect(secs(0.0001, 'minute')).toBe(1);
    expect(secs(1.5, 'hour')).toBe(5400);
    expect(secs(0)).toBe(1);
    expect(secs(-3)).toBe(1);
    expect(secs(90)).toBe(90 * 86400);
    expect(secs(91)).toBe(90 * 86400);
    expect(secs(1e12)).toBe(90 * 86400);
    expect(secs(2, 'week')).toBe(2 * 86400); // unknown unit from a link: days, not NaN
  });
});

describe('barRows around optional steps', () => {
  const step = (index: number, count: number, reached: number, optional = false, convPrev: number | null = null, convFirst = 1) =>
    ({ index, event: 'e' + index, optional, count, reached, conversionFromPrevious: convPrev, conversionFromFirst: convFirst, dropOff: 0, medianSecondsFromFirst: null });
  // 6 users enter, 4 do the optional step (2 skip it), 1 reaches the end: the figures of the server for fa > fb? > fc
  const g = { steps: [step(1, 6, 6), step(2, 4, 6, true, 1, 1), step(3, 1, 1, false, 1 / 6, 1 / 6)], conversionRate: 1 / 6, medianConversionSeconds: null } as never;
  it('measures the drop after an optional step on the users who went through it, skipped or not', () => {
    const rows = barRows(g);
    expect(rows[2].dropped).toBe(5); // 6 went through step 2, 1 reached step 3 (not 4 - 1)
    expect(rows[2].prevWidth).toBe(1);
    expect(rows[1].dropped).toBe(0); // nobody drops at an optional step
    expect(rows[1].width).toBeCloseTo(4 / 6);
    expect(rows[1].fromFirst).toBeCloseTo(4 / 6); // the share shown next to "4" is the share of those 4
    expect(rows.map((r) => r.selectable)).toEqual([false, false, true]);
  });
  it('never shows a negative drop and tolerates a result without "reached"', () => {
    const old = { steps: [{ ...step(1, 5, 5), reached: undefined }, { ...step(2, 7, 7), reached: undefined }], conversionRate: 1, medianConversionSeconds: null } as never;
    expect(barRows(old)[1].dropped).toBe(0);
    expect(barRows(old)[1].selectable).toBe(true);
  });
  it('does not divide by zero on a funnel nobody entered', () => {
    const empty = { steps: [step(1, 0, 0), step(2, 0, 0, false, null, 0)], conversionRate: 0, medianConversionSeconds: null } as never;
    expect(barRows(empty).every((r) => Number.isFinite(r.width) && Number.isFinite(r.prevWidth))).toBe(true);
  });
});

describe('droppedBody', () => {
  const q = { steps: [{ event: 'a' }, { event: 'b' }] } as never;
  it('is the funnel plus the step and the page size when there is no breakdown', () => {
    expect(droppedBody(q, 2, 50, null)).toEqual({ steps: [{ event: 'a' }, { event: 'b' }], step: 2, limit: 50 });
  });
  it('narrows the list to the breakdown group on screen, and waits until that group is known', () => {
    const bq = { ...(q as object), breakdown: { property: 'plan', limit: 5 } } as never;
    expect(droppedBody(bq, 2, 50, { breakdown: 'pro' } as never)?.breakdownValue).toBe('pro');
    expect(droppedBody(bq, 2, 50, { breakdown: '' } as never)?.breakdownValue).toBe(''); // an empty value is a value
    expect(droppedBody(bq, 2, 50, null)).toBeNull();
    expect(droppedBody(bq, 2, 50, {} as never)).toBeNull();
    expect(droppedBody(q, 2, 50, { breakdown: 'pro' } as never)).not.toHaveProperty('breakdownValue'); // stale group, no breakdown any more
  });
});

describe('funnel editor', () => {
  it('shows the window that is computed: 90 days at most, whatever the unit, and never zero or negative', () => {
    expect([clampWindow(9999, 'day'), clampWindow(9999, 'hour'), clampWindow(-5, 'day'), clampWindow(0, 'minute'), clampWindow(Number.NaN, 'day'), clampWindow(1.5, 'day')]).toEqual([90, 2160, 1, 1, 1, 1.5]);
    const norm = (windowValue: unknown) => normalizeDraft({ ...DEFAULT_DRAFT, windowValue } as never).windowValue;
    expect([norm(9999), norm(-5), norm('x'), norm(undefined), norm(7)]).toEqual([90, 1, 14, 14, 7]);
  });
  it('keeps the filters of a step open when the step moves, and closes them when it is removed', () => {
    const down = (i: number) => (i === 0 ? 1 : i === 1 ? 0 : i), without1 = (i: number) => (i === 1 ? null : i > 1 ? i - 1 : i);
    expect([...moveOpen(new Set([0, 2]), down)]).toEqual([1, 2]);
    expect([...moveOpen(new Set([0, 1, 2]), without1)]).toEqual([0, 1]);
  });
});
