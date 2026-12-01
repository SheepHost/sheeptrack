import { describe, expect, it } from 'vitest';
import { DEFAULT_PATHS, buildPathsQuery } from './paths.logic';

describe('buildPathsQuery', () => {
  const q = (p: Partial<typeof DEFAULT_PATHS>) => buildPathsQuery({ ...DEFAULT_PATHS, ...p }, {});
  it('keeps steps (2-10) and limit (1-200) whole numbers inside their bounds', () => {
    expect(q({})).toMatchObject({ steps: 4, limit: 20 });
    expect(q({ steps: Number.NaN, limit: Number.NaN })).toMatchObject({ steps: 4, limit: 20 }); // NaN used to go out as null
    expect(q({ steps: 3.4, limit: 10.5 })).toMatchObject({ steps: 3, limit: 11 });
    expect(q({ steps: 1, limit: 0 })).toMatchObject({ steps: 2, limit: 1 });
    expect(q({ steps: 2, limit: 1 })).toMatchObject({ steps: 2, limit: 1 });
    expect(q({ steps: 10, limit: 200 })).toMatchObject({ steps: 10, limit: 200 });
    expect(q({ steps: 11, limit: 201 })).toMatchObject({ steps: 10, limit: 200 });
  });
  it('omits empty start/end paths and patterns', () => {
    const r = q({ startPath: '  ', endPath: '/x ', patterns: '' });
    expect(r.startPath).toBeUndefined();
    expect(r.endPath).toBe('/x');
    expect(r.groupPatterns).toBeUndefined();
  });
});
