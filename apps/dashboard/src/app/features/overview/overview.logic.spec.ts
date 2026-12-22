import { describe, expect, it } from 'vitest';
import { measuredBefore } from './overview.logic';

describe('overview: comparison with the previous period', () => {
  const from = new Date('2026-11-01T00:00:00Z');
  it('needs a project that already existed when that period began', () => {
    expect(measuredBefore('2026-10-31T23:59:59Z', from, [0, 0, 3])).toBe(true);
    expect(measuredBefore('2026-11-01T00:00:00Z', from, [0, 0, 3])).toBe(true);
    expect(measuredBefore('2026-11-01T00:00:01Z', from, [0, 0, 3])).toBe(false);
    expect(measuredBefore('2026-12-01T00:00:00Z', from, undefined)).toBe(false);
    expect(measuredBefore('2026-12-01T00:00:00Z', from, [null, 4])).toBe(false);
  });
  it('compares anyway with imported history, or when the creation date is unknown', () => {
    expect(measuredBefore('2026-12-01T00:00:00Z', from, [12, 0])).toBe(true);
    expect(measuredBefore(undefined, from, [0])).toBe(true);
    expect(measuredBefore('not a date', from, [])).toBe(true);
  });
});
