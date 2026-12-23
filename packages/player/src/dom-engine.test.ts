import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomEngine } from './dom-engine.js';

const node = (id: number, tagName: string, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes: {}, childNodes });

function chunk(ts: number) {
  const doc = { type: 0, id: 1, childNodes: [node(2, 'html', [node(3, 'head'), node(4, 'body', [{ type: 3, id: 5, textContent: 'page' }])])] };
  return {
    first_ts: ts, last_ts: ts + 2000,
    events: [
      { type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts },
      { type: 2, data: { node: doc, initialOffset: { top: 0, left: 0 } }, timestamp: ts + 1 },
      { type: 3, data: { source: 2, type: 2, id: 4, x: 1, y: 1 }, timestamp: ts + 2000 },
    ],
  };
}

let engine: DomEngine | undefined;
afterEach(() => { engine?.destroy(); engine = undefined; vi.useRealTimers(); });

describe('DomEngine', () => {
  it('page view: measures at the recorded viewport, so the reported height shrinks for a shorter page', async () => {
    const stage = document.body.appendChild(document.createElement('div'));
    engine = new DomEngine(stage);
    engine.addChunk(0, chunk(Date.now()));
    const frame = stage.querySelector('iframe')!;
    // Like a browser: the root scroll height is never below the iframe's own (viewport) height.
    let content = 2000;
    const win = frame.contentWindow as unknown as typeof globalThis;
    Object.defineProperty(win.HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => Math.max(content, parseFloat(frame.style.height) || 0) });
    await new Promise((r) => setTimeout(r, 50));
    const report = vi.fn();
    engine.setPageView(true, report);
    expect(report).toHaveBeenLastCalledWith(800, 2000);
    content = 800; // a seek shows a shorter document in the same (expanded) iframe
    engine.seek(1000);
    expect(report).toHaveBeenLastCalledWith(800, 800);
    expect(frame.style.height).toBe('800px');
  });

  it('takes 300k events in one chunk (spreading them as arguments overflows the stack)', () => {
    engine = new DomEngine(document.body.appendChild(document.createElement('div')));
    const events = Array.from({ length: 300_000 }, (_, i) => ({ timestamp: 1000 + i, type: 3, data: { source: 1, positions: [] } }));
    expect(() => engine!.addChunk(0, { first_ts: 1000, last_ts: 301_000, events })).not.toThrow();
    expect(engine.loadedEnd()).toBe(299_999);
  });

  it('starts playing when play was requested before the first chunk built the replayer', () => {
    const stage = document.body.appendChild(document.createElement('div'));
    engine = new DomEngine(stage);
    engine.play();
    engine.addChunk(0, chunk(Date.now()));
    const r = (engine as unknown as { replayer: { service: { state: { value: string } } } }).replayer;
    expect(r.service.state.value).toBe('playing');
    expect(engine.playing()).toBe(true);
  });

  it('resync: after frames stopped (hidden tab) the rrweb timer restarts at its position instead of flying through the absence', () => {
    const stage = document.body.appendChild(document.createElement('div'));
    engine = new DomEngine(stage);
    engine.addChunk(0, chunk(Date.now()));
    engine.play();
    const replayer = (engine as unknown as { replayer: { play(t?: number): void; getCurrentTime(): number } }).replayer;
    const play = vi.spyOn(replayer, 'play');
    vi.spyOn(replayer, 'getCurrentTime').mockReturnValue(1234);
    engine.tick(1000);
    engine.resync(1100); // frames kept coming (a visibilitychange without any suspension): nothing to do
    expect(play).not.toHaveBeenCalled();
    engine.tick(1116);
    engine.resync(61_000); // a minute without frame
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith(1234);
    engine.resync(61_100); // the clock was re-armed: a second event right after does nothing
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('resync: nothing while paused (no clock to restart)', () => {
    const stage = document.body.appendChild(document.createElement('div'));
    engine = new DomEngine(stage);
    engine.addChunk(0, chunk(Date.now()));
    const replayer = (engine as unknown as { replayer: { play(t?: number): void } }).replayer;
    const play = vi.spyOn(replayer, 'play');
    engine.tick(1000);
    engine.resync(90_000);
    expect(play).not.toHaveBeenCalled();
  });

  it('Play at the end starts over: what the host does (seek(0) then play) leaves the replay at the start, playing', () => {
    const stage = document.body.appendChild(document.createElement('div'));
    engine = new DomEngine(stage);
    engine.addChunk(0, chunk(Date.now()));
    engine.setComplete(true);
    const end = engine.loadedEnd();
    expect(end).toBeGreaterThan(1500);
    engine.seek(end); // paused at the end of the recording
    expect(engine.current() >= engine.loadedEnd()).toBe(true); // the exact test main.ts's play() uses to start over
    expect(engine.playing()).toBe(false);
    engine.seek(0);
    engine.play();
    expect(engine.playing()).toBe(true);
    expect(engine.current()).toBeLessThan(500); // from the beginning, not stuck at the end
    engine.pause();
    expect(engine.playing()).toBe(false);
  });

  it('chunks added then a seek in the same tick (whole session delivered at once, jump to the live moment): the seek already has their events', () => {
    engine = new DomEngine(document.body.appendChild(document.createElement('div')));
    const t = Date.now();
    engine.addChunk(0, chunk(t));
    const inner = (engine as unknown as { replayer: { service: { state: { context: { events: { timestamp: number }[] } } }; wrapper: HTMLElement } }).replayer;
    engine.addChunk(1, { first_ts: t + 5000, last_ts: t + 6000, events: [{ type: 3, data: { source: 6, positions: [{ x: 1, y: 1, id: 4, timeOffset: 0 }] }, timestamp: t + 5000 }, { type: 3, data: { source: 2, type: 2, id: 4, x: 1, y: 1 }, timestamp: t + 6000 }] });
    expect(inner.service.state.context.events.map((e) => e.timestamp - t)).toEqual([0, 1, 2000, 5000, 6000]);
    expect(inner.wrapper.querySelector('.replayer-mouse')!.classList.contains('touch-device')).toBe(true);
    engine.seek(6000);
    expect(engine.current()).toBe(6000);
  });
});
