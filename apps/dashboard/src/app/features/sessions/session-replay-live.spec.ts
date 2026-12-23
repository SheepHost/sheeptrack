import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveUpdates } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { LIVE_POLL_MS } from './live-feed';
import { PlayerFrame } from './player-frame';
import { ReplaySource, SessionReplay } from './session-replay';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const T0 = Date.parse('2026-10-01T00:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const chunk = (seq: number) => ({ seq, kind: 'dom' as const, bytes: 1, firstTs: iso(seq * 5), lastTs: iso(seq * 5 + 4), hasFullSnapshot: seq === 0 });
const session = (live: boolean, end = 9) => ({ id: 's', distinctId: 'u', startedAt: iso(0), endedAt: iso(end), durationMs: end * 1000, live, viewed: false }) as never;
const ev = (id: string, s: number, name = '$pageview', props: object = { url: 'https://shop.test/' + id }) => ({ id, ts: iso(s), name, distinctId: 'u', props });
const answer = (o: Partial<LiveUpdates>): LiveUpdates => ({ enabled: true, live: true, asOf: iso(10), silentMs: 1000, session: session(true, 14), chunks: [], events: [], overflow: false, ...o }) as LiveUpdates;
type Msg = { type: string; [k: string]: unknown };

async function mount(o: { live?: boolean; answers?: (n: number) => Promise<LiveUpdates>; source?: Partial<ReplaySource>; noFeed?: boolean; endedAgo?: number } = {}) {
  const source: ReplaySource = { detail: async () => ({ session: session(o.live ?? true), events: [ev('a', 1)] }) as never, chunks: async () => [chunk(0), chunk(1)], chunk: async () => ({}), ...o.source };
  const feed = vi.fn(async () => (o.answers ? o.answers(feed.mock.calls.length) : answer({})));
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
    { provide: PlayerFrame, useValue: { embed: signal({ external: false, url: '', target: '*' }), failed: signal(false), retry: () => undefined } },
    { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => false } },
  ] });
  await TestBed.inject(I18n).ready;
  vi.useFakeTimers({ now: T0 + (o.endedAgo ?? 10) * 1000 });
  const f = TestBed.createComponent(SessionReplay);
  f.componentRef.setInput('source', source);
  if (!o.noFeed) f.componentRef.setInput('live', feed);
  const c = f.componentInstance as unknown as { onReady(): void; ready: boolean };
  const sent: Msg[] = [], ended = vi.fn();
  f.componentInstance.ended.subscribe(ended);
  f.detectChanges();
  const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); f.detectChanges(); await vi.advanceTimersByTimeAsync(0); f.detectChanges(); };
  for (let i = 0; i < 2; i++) await vi.advanceTimersByTimeAsync(0);
  f.detectChanges();
  const win = window; // stands for the player's window: a frame outside the document has none
  Object.defineProperty(f.nativeElement.querySelector('iframe'), 'contentWindow', { value: win });
  vi.spyOn(win, 'postMessage').mockImplementation(((m: Msg) => { sent.push(m); }) as never);
  const say = (m: Msg) => { window.dispatchEvent(new MessageEvent('message', { data: m, source: win })); f.detectChanges(); };
  c.onReady();
  await settle(1); // the first request leaves on a zero timer
  return { f, feed, sent, say, settle, ended, text: () => (f.nativeElement.textContent as string).replace(/\s+/g, ' '), of: (t: string) => sent.filter((m) => m.type === t) };
}

describe('SessionReplay: a visit happening now', () => {
  it('loads the player live, without a duration, and shows it', async () => {
    const m = await mount();
    const load = m.of('load')[0] as unknown as { meta: { live?: boolean; durationMs?: number } };
    expect(load.meta.live).toBe(true);
    expect(load.meta.durationMs).toBeUndefined();
    expect(m.f.nativeElement.querySelector('st-badge')?.textContent).toContain('Live');
    expect(m.text()).toContain('a few seconds behind');
  });

  it('hands over new chunks by position, and new pages reach the journey', async () => {
    const m = await mount({ answers: async (n) => answer(n === 2 ? { chunks: [chunk(1), chunk(2)] as never, events: [ev('a', 1), ev('b', 11)] as never } : {}) });
    await m.settle(LIVE_POLL_MS);
    expect(m.of('chunks').map((x) => (x['items'] as { seq: number }[]).map((i) => i.seq))).toEqual([[2]]);
    expect(m.f.nativeElement.querySelectorAll('.journey li')).toHaveLength(2);
    m.say({ type: 'needChunk', seq: 2 });
    await m.settle();
    expect(m.of('chunk').at(-1)).toMatchObject({ seq: 2 });
  });

  it('says an inactive visitor from the gestures and the silence together, and comes back', async () => {
    const m = await mount({ answers: async () => answer({ silentMs: 6000 }) });
    m.say({ type: 'live', following: true, idleMs: 24_000 });
    expect(m.text()).not.toContain('Visitor inactive');
    m.say({ type: 'live', following: true, idleMs: 25_000 });
    expect(m.text()).toContain('Visitor inactive');
    m.say({ type: 'live', following: false, idleMs: 0 });
    expect(m.text()).toContain('earlier moment');
  });

  it('end of the visit: plain replay with its final state, no jump to the next session, live again if the visitor returns', async () => {
    let n = 0;
    const detail = vi.fn(async () => ({ session: session(++n === 1, 9), events: [ev('a', 1), ...(n > 1 ? [ev('z', 8)] : [])] }) as never);
    const m = await mount({ source: { detail }, answers: async (k) => answer(k === 2 ? { live: false, silentMs: 121_000, session: session(false) } : {}) });
    m.say({ type: 'time', current: 8000, total: 9000, playing: true });
    await m.settle(LIVE_POLL_MS);
    expect(m.of('live').at(-1)).toEqual({ type: 'live', value: false });
    expect(m.text()).toContain('Visit over');
    expect(detail).toHaveBeenCalledTimes(2);
    expect(m.of('load')).toHaveLength(1); // same index: the player is left alone
    expect(m.f.nativeElement.querySelectorAll('.journey li')).toHaveLength(2);
    m.say({ type: 'time', current: 9000, total: 9000, playing: false });
    expect(m.ended).not.toHaveBeenCalled();
    await m.settle(20_000);
    expect(m.of('live').at(-1)).toEqual({ type: 'live', value: true });
    expect(m.text()).not.toContain('Visit over');
  });

  it('a chunk that came too late is put back in place at the end, at the same position', async () => {
    let over = false;
    const m = await mount({
      source: { chunks: async () => (over ? [chunk(0), chunk(1), chunk(2), chunk(3)] : [chunk(0), chunk(1)]) },
      answers: async (k) => { if (k < 8) return answer({ chunks: [chunk(3)] as never }); over = true; return answer({ live: false, chunks: [chunk(2)] as never }); },
    });
    await m.settle(LIVE_POLL_MS * 6);
    expect((m.of('chunks')[0]['items'] as { seq: number }[])).toHaveLength(1); // chunk 3, after waiting for 2
    m.say({ type: 'time', current: 7000, total: 9000, playing: false });
    await m.settle(LIVE_POLL_MS * 2);
    const load = m.of('load').at(-1) as unknown as { meta: { totalChunks: number; live?: boolean } };
    expect(load.meta).toMatchObject({ totalChunks: 4 });
    expect(load.meta.live).toBeUndefined();
    expect(m.of('seek').at(-1)).toEqual({ type: 'seek', ms: 7000 });
  });

  it('too many events: loads the session again', async () => {
    let n = 0;
    const m = await mount({ source: { detail: async () => ({ session: session(true), events: n++ ? [ev('a', 1), ev('b', 2), ev('c', 3)] : [ev('a', 1)] }) as never }, answers: async (k) => answer({ overflow: k === 1 }) });
    expect(m.f.nativeElement.querySelectorAll('.journey li')).toHaveLength(3);
  });

  it('a lost connection is said after three failures, not after one', async () => {
    const m = await mount({ answers: async () => { throw new Error('offline'); } });
    await m.settle(2000);
    expect(m.text()).not.toContain('Connection lost');
    await m.settle(4000);
    expect(m.text()).toContain('Connection lost');
  });

  it('without the right to follow (plan, share link): a plain replay, nothing asked', async () => {
    const m = await mount({ noFeed: true });
    await m.settle(60_000);
    expect(m.feed).not.toHaveBeenCalled();
    expect((m.of('load')[0] as unknown as { meta: { live?: boolean } }).meta.live).toBeUndefined();
    expect(m.f.nativeElement.querySelector('.live')).toBeNull();
  });

  it('the right known after the replay was loaded: starts over at the latest moment', async () => {
    const m = await mount({ noFeed: true });
    m.f.componentRef.setInput('live', async () => answer({}));
    await m.settle();
    expect((m.of('load').at(-1) as unknown as { meta: { live?: boolean } }).meta.live).toBe(true);
  });

  it('an old visit is not watched', async () => {
    const m = await mount({ live: false, endedAgo: 3600 });
    await m.settle(120_000);
    expect(m.feed).not.toHaveBeenCalled();
  });

  it('switched off in the settings meanwhile: a plain replay, without promising to resume', async () => {
    const m = await mount({ answers: async () => answer({ enabled: false, live: false }) });
    expect(m.of('live').at(-1)).toEqual({ type: 'live', value: false });
    expect(m.text()).not.toContain('Visit over');
    await m.settle(60_000);
    expect(m.feed).toHaveBeenCalledTimes(1);
  });
});
