import { describe, expect, it } from 'vitest';
import { isUnder } from './sidebar';

describe('isUnder', () => {
  it('matches the path itself, with a query, a fragment or a trailing slash', () => {
    expect(isUnder('/trends', '/trends')).toBe(true);
    expect(isUnder('/trends?project=p1&range=7d', '/trends')).toBe(true);
    expect(isUnder('/trends#top', '/trends')).toBe(true);
    expect(isUnder('/trends/', '/trends')).toBe(true);
  });

  it('matches child routes (a flag editor stays under Flags)', () => {
    expect(isUnder('/flags/abc/edit?project=p1', '/flags')).toBe(true);
    expect(isUnder('/events/live', '/events')).toBe(true);
  });

  it('does not match a sibling that only shares the prefix, nor an empty url', () => {
    expect(isUnder('/trendsetters', '/trends')).toBe(false);
    expect(isUnder('/flags-archive', '/flags')).toBe(false);
    expect(isUnder('/settings/flags', '/flags')).toBe(false);
    expect(isUnder('', '/trends')).toBe(false);
    expect(isUnder('/?next=/trends', '/trends')).toBe(false);
  });
});
