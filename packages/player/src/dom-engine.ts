import { Replayer } from '@rrweb/replay';
import type { DomChunk } from '@sheeptrack/protocol';
import { fit, type Engine } from './engine.js';
import { sanitizeEvents } from './sanitize.js';
import { domMarkers } from './markers.js';
import { domActivity, domContext, type Context } from './activity.js';
import type { Marker } from './messages.js';

type Ev = { timestamp: number; type: number; data?: unknown };

/** Mode DOM: @rrweb/replay renders into its own iframe (sandbox="allow-same-origin" — never allow-scripts, SEC-07). */
export class DomEngine implements Engine {
  private events: Ev[] = [];
  private replayer?: Replayer;
  private origin = 0; // chunk 0 first_ts
  private skew = 0; // first rrweb event - origin
  private end = 0;
  private isPlaying = false;
  private stalled = false;
  private complete = false;
  private speed = 1;
  private acts: number[] = [];
  private ctx: Context[] = [];
  private size = { w: 0, h: 0 };
  private ro?: ResizeObserver;

  constructor(private stage: HTMLElement, private base?: string) {}

  addChunk(seq: number, data: unknown): Marker[] {
    const c = data as DomChunk;
    const evs = (Array.isArray(c.events) ? c.events : []).filter((e): e is Ev => typeof (e as Ev)?.timestamp === 'number' && typeof (e as Ev).type === 'number');
    if (seq === 0) this.origin = c.first_ts;
    sanitizeEvents(evs, this.base);
    if (this.replayer) for (const e of evs) this.replayer.addEvent(e as never);
    else {
      this.events.push(...evs);
      if (this.events.length >= 2) this.start();
    }
    if (evs.length) this.end = Math.max(this.end, evs[evs.length - 1].timestamp - this.origin);
    this.acts.push(...domActivity(evs, this.origin));
    this.ctx.push(...domContext(evs, this.origin, this.base));
    return domMarkers(evs, this.origin);
  }

  private start() {
    this.skew = this.events[0].timestamp - this.origin;
    const r = new Replayer(this.events as never, {
      root: this.stage,
      speed: this.speed,
      skipInactive: false, // inactivity is skipped by the host from our own activity ranges (activity.ts)
      showWarning: false,
      triggerFocus: false,
      // Canvas replay would add allow-scripts to the inner iframe sandbox: excluded on purpose (SEC-07).
      UNSAFE_replayCanvas: false,
    });
    this.replayer = r;
    r.on('resize', (d: unknown) => {
      const { width, height } = d as { width: number; height: number };
      this.size = { w: width, h: height };
      this.layout();
    });
    r.on('finish', () => {
      this.isPlaying = false;
      this.stalled = !this.complete;
    });
    this.ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => this.layout());
    this.ro?.observe(this.stage);
    r.pause(0); // draw the preview frame
  }

  private layout() {
    const w = this.replayer?.wrapper;
    if (w && this.size.w) fit(this.stage, w, this.size.w, this.size.h);
  }

  setComplete(c: boolean) { this.complete = c; }
  play() {
    this.stalled = false;
    this.isPlaying = true;
    this.replayer?.play(Math.max(0, this.current() - this.skew));
  }
  pause() { this.isPlaying = false; this.replayer?.pause(); }
  seek(ms: number) {
    const t = Math.max(0, Math.min(ms, this.end)) - this.skew;
    if (this.isPlaying) this.replayer?.play(Math.max(0, t));
    else this.replayer?.pause(Math.max(0, t));
  }
  setSpeed(s: number) { this.speed = s; this.replayer?.setConfig({ speed: s }); }
  activity() { return this.acts; }
  context() { return this.ctx; }
  current() { return (this.replayer?.getCurrentTime() ?? 0) + this.skew; }
  loadedEnd() { return this.end; }
  playing() { return this.isPlaying; }
  waiting() { return this.stalled; }
  tick() {}
  destroy() { this.ro?.disconnect(); this.replayer?.destroy(); }
}
