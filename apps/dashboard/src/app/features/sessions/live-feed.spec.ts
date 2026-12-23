import { HttpErrorResponse } from '@angular/common/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChunkInfo, LiveUpdates, TimelineEvent } from '../../core/api-observe';
import { HOLE_WAIT_MS, LIVE_POLL_MS, LiveChunks, LiveFeed, LiveFeedHooks, RESUME_WINDOW_MS, SLOW_POLL_MS, mergeEvents } from './live-feed';

const chunk = (seq: number): ChunkInfo => ({ seq, kind: 'dom', bytes: 1, firstTs: new Date(seq * 5000).toISOString(), lastTs: new Date(seq * 5000 + 4000).toISOString() });
const seqs = (c: ChunkInfo[]) => c.map((x) => x.seq);
const ev = (id: string, s: number) => ({ id, ts: new Date(s * 1000).toISOString(), name: 'x', distinctId: null, props: null }) as TimelineEvent;

describe('LiveChunks', () => {
  it('adds what follows, once, whatever the order it comes in', () => {
    const l = new LiveChunks(), known = [chunk(0), chunk(1)];
    expect(l.add(known, [chunk(1)], 0)).toBe(known);
    expect(l.add(known, [], 0)).toBe(known);
    expect(seqs(l.add(known, [chunk(3), chunk(2), chunk(1)], 0))).toEqual([0, 1, 2, 3]);
    expect(l.skipped).toBe(false);
  });
  it('waits for a missing chunk, then for exactly HOLE_WAIT_MS, and goes on without it', () => {
    const l = new LiveChunks(), known = [chunk(0)];
    expect(l.add(known, [chunk(2)], 1000)).toBe(known);
    expect(l.add(known, [chunk(2)], 1000 + HOLE_WAIT_MS - 1)).toBe(known); // seen again: the wait does not start over
    const out = l.add(known, [], 1000 + HOLE_WAIT_MS);
    expect(seqs(out)).toEqual([0, 2]);
    expect(l.add(out, [chunk(1)], 20_000)).toBe(out); // too late for its place
    expect(l.skipped).toBe(true);
  });
  it('the missing chunk arriving in time releases the held one', () => {
    const l = new LiveChunks(), known = [chunk(0)];
    l.add(known, [chunk(2)], 0);
    expect(seqs(l.add(known, [chunk(1)], 2000))).toEqual([0, 1, 2]);
  });
  it('starts from nothing', () => expect(seqs(new LiveChunks().add([], [chunk(0)], 0))).toEqual([0]));
});

describe('mergeEvents', () => {
  it('drops the known ones and keeps the time order', () => {
    const known = [ev('a', 1), ev('c', 3)];
    expect(mergeEvents(known, [ev('c', 3)])).toBe(known);
    expect(mergeEvents(known, [ev('b', 2), ev('a', 1), ev('d', 4)]).map((e) => e.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('LiveFeed', () => {
  let hidden = false;
  beforeEach(() => { vi.useFakeTimers(); hidden = false; vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const answer = (o: Partial<LiveUpdates> = {}) => ({ enabled: true, live: true, asOf: 't1', silentMs: 0, chunks: [], events: [], overflow: false, session: {}, ...o }) as LiveUpdates;
  function start(fetch: LiveFeedHooks['fetch'], live = true) {
    const h = { fetch: vi.fn(fetch), reload: vi.fn(async () => undefined), update: vi.fn(), failures: vi.fn(), stopped: vi.fn() };
    return { h, feed: new LiveFeed(h, live) };
  }
  const show = (v: boolean) => { hidden = !v; document.dispatchEvent(new Event('visibilitychange')); };

  it('asks every 2 s and passes back the time of the last answer', async () => {
    let n = 0;
    const { h, feed } = start(async () => answer({ asOf: 't' + ++n }));
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS * 2);
    expect(h.fetch.mock.calls.map((c) => c[0])).toEqual([undefined, 't1', 't2']);
    feed.stop();
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS * 5);
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });
  it('never has two requests out, even when the tab comes back meanwhile', async () => {
    const { h } = start(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(0);
    show(false); show(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it('asks nothing while the tab is hidden, and at once when it is back', async () => {
    const { h, feed } = start(async () => answer());
    await vi.advanceTimersByTimeAsync(0);
    show(false);
    await vi.advanceTimersByTimeAsync(60_000);
    const before = h.fetch.mock.calls.length;
    expect(before).toBeLessThanOrEqual(2);
    show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.fetch).toHaveBeenCalledTimes(before + 1);
    expect(h.reload).not.toHaveBeenCalled();
    feed.stop();
  });
  it('opened in a hidden tab: loads the session again first, the first answer would not reach back far enough', async () => {
    hidden = true;
    const { h, feed } = start(async () => answer());
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.fetch).not.toHaveBeenCalled();
    show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.reload).toHaveBeenCalledTimes(1);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    feed.stop();
  });
  it('a cut network: waits longer each time, says how many failures, then says it works again', async () => {
    let up = false;
    const { h, feed } = start(async () => { if (!up) throw new HttpErrorResponse({ status: 0 }); return answer(); });
    await vi.advanceTimersByTimeAsync(2000 + 4000);
    expect(h.failures.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
    up = true;
    await vi.advanceTimersByTimeAsync(8000);
    expect(h.failures).toHaveBeenLastCalledWith(0);
    feed.stop();
  });
  it('an answer that could not be applied is asked again', async () => {
    const { h, feed } = start(async () => answer({ asOf: 'later' }));
    h.update.mockRejectedValueOnce(new Error('reload failed'));
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(h.fetch.mock.calls.map((c) => c[0])).toEqual([undefined, undefined]);
    feed.stop();
  });
  it.each([402, 403, 404])('stops for good on %i', async (status) => {
    const { h } = start(async () => { throw new HttpErrorResponse({ status }); });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.stopped).toHaveBeenCalledTimes(1);
  });
  it('visit over: asks rarely, until the visitor is gone for good; switched off: stops', async () => {
    let silentMs = RESUME_WINDOW_MS - 1;
    const { h } = start(async () => answer({ live: false, silentMs }), false);
    await vi.advanceTimersByTimeAsync(SLOW_POLL_MS - 1);
    expect(h.fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    silentMs = RESUME_WINDOW_MS;
    await vi.advanceTimersByTimeAsync(SLOW_POLL_MS);
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(h.stopped).toHaveBeenCalledTimes(1);
    const off = start(async () => answer({ enabled: false, live: false }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(off.h.fetch).toHaveBeenCalledTimes(1);
  });
});
