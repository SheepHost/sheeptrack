import { describe, expect, it } from 'vitest';
import { patchAt, removeAt, toggleIn } from './list';

describe('list helpers', () => {
  it('patch, remove and toggle without mutating', () => {
    const a = [{ k: 1 }, { k: 2 }];
    expect(patchAt(a, 1, { k: 5 })).toEqual([{ k: 1 }, { k: 5 }]);
    expect(removeAt(a, 0)).toEqual([{ k: 2 }]);
    expect(a).toEqual([{ k: 1 }, { k: 2 }]);
    const s = new Set([1]);
    expect([...toggleIn(s, 1)]).toEqual([]);
    expect([...toggleIn(s, 2)]).toEqual([1, 2]);
    expect([...s]).toEqual([1]);
  });
});
