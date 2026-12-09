import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FramesEngine, validFrame } from './frames-engine.js';

const frame = (ts: number, mime = 'image/webp', data = 'AAAA') => ({ ts, w: 100, h: 200, mime, data });
const chunk = (first: number, last: number, frames: unknown[], events: unknown[] = []) => ({ first_ts: first, last_ts: last, frames, events });

let stage: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="s"></div>'; stage = document.getElementById('s')!; });

describe('FramesEngine: very large chunks', () => {
  it('takes 300k events in one chunk (spreading them as arguments overflows the stack)', () => {
    const e = new FramesEngine(stage);
    const events = Array.from({ length: 300_000 }, (_, i) => ({ ts: 1000 + i, type: 'touch', data: { x: 1, y: 1 } }));
    expect(() => e.addChunk(0, chunk(1000, 301_000, [frame(1000)], events))).not.toThrow();
    expect(() => e.addChunk(1, chunk(301_000, 302_000, [frame(301_000)]))).not.toThrow();
    expect(e.loadedEnd()).toBe(301_000);
  });
});

describe('FramesEngine', () => {
  it('shows the right frame at the right time, at any speed', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(1000, 6000, [frame(1000), frame(2000), frame(3000)]));
    e.setComplete(true);
    const t0 = 1000;
    vi.spyOn(performance, 'now').mockReturnValue(t0);
    e.play();
    e.tick(t0 + 1500); // 1.5 s at 1x -> frame 1 (ts 2000 is at 1000ms rel -> yes)
    expect(e.current()).toBeCloseTo(1500);
    expect(e.frameIndex()).toBe(1);
    e.setSpeed(4);
    e.tick(t0 + 2000); // +500ms real = +2000 media -> 3500, frame 2
    expect(e.current()).toBeCloseTo(3500);
    expect(e.frameIndex()).toBe(2);
    e.tick(t0 + 5000); // past the end: clamps and stops
    expect(e.current()).toBe(5000);
    expect(e.playing()).toBe(false);
  });

  it('resync: after a hidden tab the clock restarts instead of jumping by the whole absence', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(0, 120_000, [frame(0), frame(60_000)]));
    e.setComplete(true);
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    e.play();
    e.tick(1016);
    expect(e.current()).toBeCloseTo(16);
    e.resync(61_000); // the tab was hidden for one minute
    e.tick(61_016);
    expect(e.current()).toBeCloseTo(32);
    const paused = new FramesEngine(stage);
    paused.resync(5); // no effect while paused
    expect(paused.playing()).toBe(false);
  });

  it('touch ripples: none for a masked touch (no coordinates), one at the right place otherwise; seek before the first frame clears the picture', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(1000, 5000, [frame(1300)], [
      { type: 'touch', ts: 2000, data: { action: 'down', masked: true } },
      { type: 'touch', ts: 2000, data: { action: 'down', x: 30, y: 40 } },
    ]));
    e.seek(1100); // 1000 + 1100 = 2100 media time, inside the ripple window
    const ripples = stage.querySelectorAll('.ripple');
    expect(ripples).toHaveLength(1);
    expect((ripples[0] as HTMLElement).style.left).toBe('30px');
    expect(e.frameIndex()).toBe(0);
    e.seek(0); // t = 1000, before the first frame (1300)
    expect(e.frameIndex()).toBe(-1);
    expect(stage.querySelector('img')?.hasAttribute('src') ?? false).toBe(false);
  });

  it('seeks backwards and reports waiting at the end of loaded data', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(0, 1000, [frame(0), frame(500)]));
    e.seek(600);
    expect(e.frameIndex()).toBe(1);
    e.seek(100);
    expect(e.frameIndex()).toBe(0);
    e.play();
    e.tick(performance.now() + 5000);
    expect(e.waiting()).toBe(true);
    e.addChunk(1, chunk(1000, 2000, [frame(1500)]));
    expect(e.waiting()).toBe(false);
  });

  it('draws a touch overlay only around the event time', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(0, 2000, [frame(0)], [{ ts: 1000, type: 'touch', data: { x: 10, y: 20 } }]));
    e.seek(1100);
    expect(stage.querySelectorAll('.ripple')).toHaveLength(1);
    e.seek(1800);
    expect(stage.querySelectorAll('.ripple')).toHaveLength(0);
  });

  it('reports user activity and screen / viewport context for the host', () => {
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(1000, 20000, [frame(1000), frame(5000)], [
      { ts: 2000, type: 'touch', data: { x: 1, y: 2 } }, { ts: 3000, type: 'log', data: { message: 'x' } },
      { ts: 9000, type: 'screen', data: { name: 'Checkout' } },
    ]));
    expect(e.activity()).toEqual([1000, 8000]); // logs are not user activity
    expect(e.context()).toEqual([{ t: 0, w: 100, h: 200 }, { t: 8000, url: 'Checkout' }]);
  });

  it('refuses frames that could smuggle anything into the data URI', () => {
    expect(validFrame(frame(0))).toBe(true);
    expect(validFrame(frame(0, 'image/svg+xml'))).toBe(false);
    expect(validFrame(frame(0, 'text/html'))).toBe(false);
    expect(validFrame(frame(0, 'image/webp', '"><script>alert(1)</script>'))).toBe(false);
    const e = new FramesEngine(stage);
    e.addChunk(0, chunk(0, 10, [frame(0, 'image/svg+xml')]));
    expect(stage.querySelector('img')!.getAttribute('src')).toBeNull();
  });
});
