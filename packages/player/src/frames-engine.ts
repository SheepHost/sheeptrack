import type { FramesChunk } from '@sheeptrack/protocol';
import { fit, type Engine } from './engine.js';
import { framesMarkers } from './markers.js';
import { framesActivity, framesContext, type Context } from './activity.js';
import type { Marker } from './messages.js';
import { pushAll } from './push.js';

type Frame = FramesChunk['frames'][number];
type Ev = FramesChunk['events'][number];

const MIMES = new Set(['image/webp', 'image/jpeg']);
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const TOUCH_MS = 450; // ripple lifetime in media time

/** Strict check: a frame becomes `data:<mime>;base64,<data>`, so nothing else may get through. */
export function validFrame(f: Omit<Frame, 'mime'> & { mime: string }): boolean {
  return Number.isFinite(f?.ts) && f.w > 0 && f.h > 0 && MIMES.has(f.mime) && typeof f.data === 'string' && B64.test(f.data);
}

export class FramesEngine implements Engine {
  private frames: Frame[] = [];
  private events: Ev[] = [];
  private origin = 0;
  private hasOrigin = false;
  private end = 0;
  private pos = 0;
  private isPlaying = false;
  private speed = 1;
  private acts: number[] = [];
  private ctx: Context[] = [];
  private size?: Context;
  private complete = false;
  private last = 0;
  private shown = -1;
  private ripples = new Map<number, HTMLElement>();
  private box = document.createElement('div');
  private img = document.createElement('img');
  private overlay = document.createElement('div');
  private ro: ResizeObserver | undefined;

  /** origin: first_ts of chunk 0, required when the first chunk fed is not chunk 0 (start from a checkpoint). */
  constructor(private stage: HTMLElement, origin?: number) {
    this.origin = origin ?? 0;
    this.hasOrigin = origin !== undefined;
    this.box.className = 'frames-box';
    this.img.alt = '';
    this.img.draggable = false;
    this.overlay.className = 'frames-overlay';
    this.box.append(this.img, this.overlay);
    stage.append(this.box);
    this.ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => this.layout());
    this.ro?.observe(stage);
  }

  addChunk(seq: number, data: unknown): Marker[] {
    const c = data as FramesChunk;
    if (seq === 0 && !this.hasOrigin) this.origin = c.first_ts;
    const frames = (Array.isArray(c.frames) ? c.frames : []).filter(validFrame);
    const events = (Array.isArray(c.events) ? c.events : []).filter((e) => Number.isFinite(e?.ts) && typeof e.data === 'object' && e.data !== null);
    pushAll(this.frames, frames); // chunks arrive in order, so the arrays stay sorted
    pushAll(this.events, events);
    this.end = Math.max(this.end, (Number.isFinite(c.last_ts) ? c.last_ts : 0) - this.origin);
    pushAll(this.acts, framesActivity(events, this.origin));
    // Frame size changes give the viewport (rotation, split screen).
    for (const f of frames) if (!this.size || this.size.w !== f.w || this.size.h !== f.h) { this.size = { t: f.ts - this.origin, w: f.w, h: f.h }; this.ctx.push(this.size); }
    pushAll(this.ctx, framesContext(events, this.origin));
    this.ctx.sort((a, b) => a.t - b.t);
    if (this.shown < 0) this.render();
    return framesMarkers(events, this.origin);
  }

  setComplete(c: boolean) { this.complete = c; }
  play() { if (!this.isPlaying) { this.isPlaying = true; this.last = performance.now(); } }
  pause() { this.isPlaying = false; }
  seek(ms: number) { this.pos = Math.min(Math.max(0, ms), this.end); this.render(); }
  setSpeed(s: number) { this.speed = s; }
  activity() { return this.acts; }
  context() { return this.ctx; }
  current() { return this.pos; }
  loadedEnd() { return this.end; }
  playing() { return this.isPlaying; }
  waiting() { return this.isPlaying && !this.complete && this.pos >= this.end; }

  /** A hidden tab suspends requestAnimationFrame: on return, restart the clock so the first tick does not jump by the time spent away. */
  resync(now: number) { if (this.isPlaying) this.last = now; }

  tick(now: number) {
    if (!this.isPlaying) return;
    const dt = (now - this.last) * this.speed;
    this.last = now;
    this.pos += dt;
    if (this.pos >= this.end) {
      this.pos = this.end;
      if (this.complete) this.isPlaying = false;
    }
    this.render();
  }

  /** Index of the displayed frame (exposed for tests). */
  frameIndex() { return this.shown; }

  private render() {
    const t = this.origin + this.pos;
    const i = bisect(this.frames, t);
    if (i !== this.shown && i >= 0) {
      const f = this.frames[i];
      this.shown = i;
      this.img.src = `data:${f.mime};base64,${f.data}`;
      this.layout(f);
    } else if (i < 0 && this.shown >= 0) {
      // Seek to before the first frame: leave no picture of a later moment on screen.
      this.shown = -1;
      this.img.removeAttribute('src');
    }
    // Touch ripples: touch events inside the last TOUCH_MS of media time.
    const live = new Set<number>();
    this.events.forEach((e, k) => {
      if (e.type === 'touch' && e.ts <= t && e.ts > t - TOUCH_MS) live.add(k);
    });
    for (const [k, el] of this.ripples) if (!live.has(k)) { el.remove(); this.ripples.delete(k); }
    for (const k of live) {
      if (this.ripples.has(k)) continue;
      const d = this.events[k].data as { x?: number; y?: number };
      if (!Number.isFinite(d.x) || !Number.isFinite(d.y)) { live.delete(k); continue; } // a touch in a masked area carries no coordinates: no ripple at (0, 0)
      const el = document.createElement('i');
      el.className = 'ripple';
      el.style.left = `${Number(d.x) || 0}px`;
      el.style.top = `${Number(d.y) || 0}px`;
      this.overlay.append(el);
      this.ripples.set(k, el);
    }
  }

  private layout(f = this.frames[this.shown]) {
    if (f) fit(this.stage, this.box, f.w, f.h);
  }

  destroy() { this.ro?.disconnect(); this.box.remove(); }
}

/** Index of the last element with ts <= t, or -1. */
function bisect(a: { ts: number }[], t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].ts <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}
