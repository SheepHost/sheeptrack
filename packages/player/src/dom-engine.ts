import { Replayer } from '@rrweb/replay';
import type { DomChunk } from '@sheeptrack/protocol';
import { fit, fitWidth, type Engine } from './engine.js';
import { sanitizeEvents } from './sanitize.js';
import { domMarkers } from './markers.js';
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
  private skip = false;
  private size = { w: 0, h: 0 };
  private ro?: ResizeObserver;
  private page?: (width: number, height: number) => void;
  private reported = '';
  private settle?: ReturnType<typeof setInterval>;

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
    return domMarkers(evs, this.origin);
  }

  private start() {
    this.skew = this.events[0].timestamp - this.origin;
    const r = new Replayer(this.events as never, {
      root: this.stage,
      speed: this.speed,
      skipInactive: this.skip,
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
    this.remeasure();
  }

  private layout() {
    const w = this.replayer?.wrapper;
    if (!w || !this.size.w) return;
    if (!this.page) { fit(this.stage, w, this.size.w, this.size.h); return; }
    // Page view: the iframe gets the full document height (no inner scroll, fixed elements at their top-of-page place),
    // scaled to the stage width. The parent sizes the frame from the reported size and scrolls it with the heatmap.
    // Clicks are recorded relative to the document size (doc_w x doc_h), which can exceed the viewport (horizontal overflow).
    const doc = this.docSize(), cw = Math.max(this.size.w, doc.w), h = Math.max(this.size.h, doc.h);
    const f = this.replayer?.iframe;
    if (f) { f.style.width = `${cw}px`; f.style.height = `${h}px`; }
    fitWidth(this.stage, w, cw, h);
    const key = `${cw}x${h}`;
    if (key !== this.reported) { this.reported = key; this.page(cw, h); }
  }

  /** Scroll size of the rebuilt document; 0 when the player cannot read it (opaque origin, see README). */
  private docSize(): { w: number; h: number } {
    try {
      const d = this.replayer?.iframe.contentDocument, e = d?.documentElement, b = d?.body;
      return { w: Math.max(e?.scrollWidth ?? 0, b?.scrollWidth ?? 0), h: Math.max(e?.scrollHeight ?? 0, b?.scrollHeight ?? 0) };
    } catch { return { w: 0, h: 0 }; }
  }

  /** Images, fonts and late mutations change the document height for a while after a seek: measure again. */
  private remeasure() {
    if (!this.page) return;
    clearInterval(this.settle);
    let n = 0;
    this.layout();
    this.settle = setInterval(() => { this.layout(); if (++n >= 20) clearInterval(this.settle); }, 250);
  }

  setPageView(on: boolean, report: (width: number, height: number) => void) {
    this.page = on ? report : undefined;
    this.reported = '';
    const f = this.replayer?.iframe;
    if (!on && f) { f.style.width = ''; f.style.height = ''; }
    this.remeasure();
    if (!on) this.layout();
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
    this.remeasure();
  }
  setSpeed(s: number) { this.speed = s; this.replayer?.setConfig({ speed: s }); }
  setSkipInactive(s: boolean) { this.skip = s; this.replayer?.setConfig({ skipInactive: s }); }
  current() { return (this.replayer?.getCurrentTime() ?? 0) + this.skew; }
  loadedEnd() { return this.end; }
  playing() { return this.isPlaying; }
  waiting() { return this.stalled; }
  tick() {}
  destroy() { clearInterval(this.settle); this.ro?.disconnect(); this.replayer?.destroy(); }
}
