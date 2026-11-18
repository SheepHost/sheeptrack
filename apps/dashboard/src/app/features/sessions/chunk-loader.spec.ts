import { describe, expect, it } from 'vitest';
import { ChunkLoader } from './chunk-loader';

const tick = () => new Promise((r) => setTimeout(r, 0));
function setup(fail = new Set<number>()) {
  const calls: number[] = [], delivered: number[] = [], waiting = new Map<number, () => void>();
  let errors = 0;
  const l = new ChunkLoader(
    (i) => { calls.push(i); return new Promise((res, rej) => waiting.set(i, () => (fail.has(i) ? rej(new Error('x')) : res({ i })))); },
    (i) => delivered.push(i),
    () => errors++,
  );
  const finish = async (i: number) => { waiting.get(i)!(); waiting.delete(i); await tick(); };
  return { l, calls, delivered, finish, errors: () => errors, fail };
}

describe('ChunkLoader', () => {
  it('downloads 4 chunks at a time and delivers each as it arrives', async () => {
    const s = setup();
    for (let i = 0; i < 6; i++) s.l.want(i);
    expect(s.calls).toEqual([0, 1, 2, 3]);
    await s.finish(2);
    expect(s.delivered).toEqual([2]);
    expect(s.calls).toEqual([0, 1, 2, 3, 4]);
    s.l.want(3); // already in flight: not fetched twice
    expect(s.calls.filter((c) => c === 3)).toHaveLength(1);
  });

  it('serves a chunk asked again from the cache', async () => {
    const s = setup();
    s.l.want(7);
    await s.finish(7);
    s.l.want(7);
    expect(s.calls).toEqual([7]);
    expect(s.delivered).toEqual([7, 7]);
  });

  it('reports a failed download and retries it on demand', async () => {
    const s = setup(new Set([1]));
    s.l.want(1);
    await s.finish(1);
    expect(s.errors()).toBe(1);
    s.fail.clear();
    s.l.retry();
    expect(s.calls).toEqual([1, 1]);
    await s.finish(1);
    expect(s.delivered).toEqual([1]);
  });

  it('ignores the downloads of a previous session after reset', async () => {
    const s = setup();
    s.l.want(0);
    s.l.reset();
    await s.finish(0);
    expect(s.delivered).toEqual([]);
  });
});
