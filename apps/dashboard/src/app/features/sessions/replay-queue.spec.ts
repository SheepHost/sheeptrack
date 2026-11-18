import { TestBed } from '@angular/core/testing';
import { ObserveApi } from '../../core/api-observe';
import { ReplayQueue, isQueueNavigation } from './replay-queue';

function setup(pages: { items: { id: string }[]; nextCursor: string | null }[]) {
  const calls: unknown[] = [];
  const api = { sessions: (_p: string, q: unknown) => { calls.push(q); return Promise.resolve(pages.shift()!); } };
  TestBed.configureTestingModule({ providers: [{ provide: ObserveApi, useValue: api }] });
  return { q: TestBed.inject(ReplayQueue), calls };
}

describe('ReplayQueue', () => {
  it('keeps paging past pages that bring only sessions already queued', async () => {
    const { q, calls } = setup([{ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'c2' }, { items: [{ id: 'c' }], nextCursor: null }]);
    q.set({ project: 'p', ids: ['a', 'b'], query: { from: 'x' }, nextCursor: 'c1', playlist: null });
    expect(await q.next('p', 'b')).toBe('c');
    expect(calls).toEqual([{ from: 'x', cursor: 'c1' }, { from: 'x', cursor: 'c2' }]);
    expect(q.hasNext('p', 'c')).toBe(false);
  });

  it('gives up when another list replaced the queue during the request', async () => {
    const { q } = setup([{ items: [{ id: 'z' }], nextCursor: null }]);
    q.set({ project: 'p', ids: ['a'], query: {}, nextCursor: 'c1', playlist: null });
    const pending = q.next('p', 'a');
    q.set({ project: 'p', ids: ['x', 'y'], query: {}, nextCursor: null, playlist: null });
    expect(await pending).toBeNull();
    expect(q.state()?.ids).toEqual(['x', 'y']);
  });

  it('is dropped for a replay opened outside a list', () => {
    const { q } = setup([]);
    q.set({ project: 'p', ids: ['a', 'b'], query: {}, nextCursor: null, playlist: null });
    expect(isQueueNavigation(undefined)).toBe(false);
    expect(isQueueNavigation({ replayQueue: true })).toBe(true);
    q.clear();
    expect(q.hasNext('p', 'a')).toBe(false);
  });
});
