import { describe, expect, it } from 'vitest';
import { Filters } from '../../core/filters';
import { backQuery } from './list-return';

const now = (p: Partial<Filters> = {}): Filters => ({ org: 'o1', project: 'p1', range: '7d', from: null, to: null, env: null, version: null, ...p });

describe('backQuery', () => {
  it('keeps the list criteria (filters, sort, collection) as they were', () => {
    expect(backQuery({ org: 'o1', project: 'p1', hasError: '1', sort: 'duration', playlist: 'pl1' }, now())).toEqual({ org: 'o1', project: 'p1', hasError: '1', sort: 'duration', playlist: 'pl1' });
  });
  it('applies the period chosen since over the one the list was left with', () => {
    expect(backQuery({ project: 'p1', range: '30d', hasError: '1' }, now({ range: '24h' }))).toEqual({ org: 'o1', project: 'p1', range: '24h', hasError: '1' });
  });
  it('drops a global filter that is back to its default instead of keeping the old value (7d is the default period)', () => {
    const q = backQuery({ project: 'p1', range: '30d', env: 'prod', version: '1.2' }, now());
    expect(q).toEqual({ org: 'o1', project: 'p1' });
    expect('range' in q).toBe(false);
  });
  it('replaces custom bounds, and removes them when the period is no longer custom', () => {
    expect(backQuery({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }, now({ range: 'custom', from: '2026-02-01', to: '2026-02-05' })))
      .toMatchObject({ range: 'custom', from: '2026-02-01', to: '2026-02-05' });
    const q = backQuery({ range: 'custom', from: '2026-01-01', to: '2026-01-31' }, now({ range: '90d' }));
    expect(q).toEqual({ org: 'o1', project: 'p1', range: '90d' });
  });
  it('works with an empty list query', () => {
    expect(backQuery({}, now({ env: 'prod' }))).toEqual({ org: 'o1', project: 'p1', env: 'prod' });
  });
});
