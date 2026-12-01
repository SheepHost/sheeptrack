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

  it('treats a synchronous throw of the fetch as a failed download', async () => {
    let errors = 0, throws = true;
    const delivered: number[] = [];
    const l = new ChunkLoader((i) => { if (throws) throw new Error('sync'); return Promise.resolve({ i }); }, (i) => delivered.push(i), () => errors++);
    l.want(0);
    await tick();
    expect(errors).toBe(1);
    throws = false;
    l.retry();
    await tick();
    expect(delivered).toEqual([0]);
  });

  it('honours a retry() made from inside onError', async () => {
    let fail = true, calls = 0;
    const delivered: number[] = [];
    const l: ChunkLoader = new ChunkLoader(
      () => { calls++; return fail ? Promise.reject(new Error('x')) : Promise.resolve('ok'); },
      (i) => delivered.push(i),
      () => { fail = false; l.retry(); },
    );
    l.want(3);
    await tick(); await tick();
    expect(calls).toBe(2);
    expect(delivered).toEqual([3]);
  });
});

describe('ChunkLoader cache is least-recently-used', () => {
  it('a chunk asked again stays cached when the oldest ones are evicted', async () => {
    const s = setup();
    for (let i = 0; i < ChunkLoader.CACHE; i++) { s.l.want(i); await s.finish(i); }
    s.calls.length = 0;
    s.l.want(0);                      // chunk 0 is the oldest, and it is used again now
    expect(s.calls).toEqual([]);      // served from the cache
    s.l.want(ChunkLoader.CACHE); await s.finish(ChunkLoader.CACHE); // one more: something must go
    s.calls.length = 0;
    s.l.want(0);
    expect(s.calls).toEqual([]);      // 0 was refreshed, it is still there (FIFO dropped it)
    s.l.want(1);
    expect(s.calls).toEqual([1]);     // 1 was the least recently used
  });
});
