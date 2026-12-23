import { Replayer } from '@rrweb/replay';
import type { DomChunk } from '@sheeptrack/protocol';
import { fit, fitWidth, type Engine } from './engine.js';
import { sanitizeEvents } from './sanitize.js';
import { CanvasPainter, parseCanvasFrame, parseImageDataUrl } from './canvas.js';
import { domActivity, domContext, type Context } from './activity.js';
import { LabelIndex } from './labels.js';
import type { ClickLabel } from './messages.js';
import { pushAll } from './push.js';

type Ev = { timestamp: number; type: number; data?: unknown };

/** Mode DOM: @rrweb/replay renders into its own iframe (sandbox="allow-same-origin" — never allow-scripts, SEC-07). */
export class DomEngine implements Engine {
  private events: Ev[] = [];
  private replayer?: Replayer;
  private origin = 0; // chunk 0 first_ts
  private hasOrigin = false;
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
  private painter?: CanvasPainter;
  /** Canvas snapshots (`rr_dataURL`) stripped from each event, painted once rrweb has built the nodes. */
  private canvasShots = new WeakMap<object, { id: number; url: unknown }[]>();
  private page?: (width: number, height: number) => void;
  private reported = '';
  private settle?: ReturnType<typeof setInterval>;
  private lastTick = 0;
  private labels = new LabelIndex();

  /** origin: first_ts of chunk 0, required when the first chunk fed is not chunk 0 (start from a checkpoint). */
  constructor(private stage: HTMLElement, private base?: string, origin?: number) {
    this.origin = origin ?? 0;
    this.hasOrigin = origin !== undefined;
  }

  addChunk(seq: number, data: unknown): void {
    const c = data as DomChunk;
    const evs = (Array.isArray(c.events) ? c.events : []).filter((e): e is Ev => typeof (e as Ev)?.timestamp === 'number' && typeof (e as Ev).type === 'number');
    if (seq === 0 && !this.hasOrigin) this.origin = c.first_ts;
    sanitizeEvents(evs, this.base, (e, id, url) => {
      const l = this.canvasShots.get(e);
      if (l) l.push({ id, url }); else this.canvasShots.set(e, [{ id, url }]);
    });
    if (this.replayer) for (const e of evs) this.append(this.replayer, e);
    else {
      pushAll(this.events, this.events.length ? evs : fromSnapshot(evs));
      if (this.events.length >= 2) this.start();
    }
    if (evs.length) this.end = Math.max(this.end, evs[evs.length - 1].timestamp - this.origin);
    pushAll(this.acts, domActivity(evs, this.origin));
    pushAll(this.ctx, domContext(evs, this.origin, this.base));
    this.labels.apply(evs, this.origin);
  }

  /**
   * Replayer.addEvent() hands the event over in a microtask: a seek made right after it (every chunk of a session delivered at once, a jump
   * to the latest moment of a live visit) runs without the event, which is then applied to rrweb's virtual document and never drawn.
   * Same call, made now.
   */
  private append(r: Replayer, e: Ev) {
    if (e.type === 3 && isTouch(e.data)) r.wrapper.querySelector('.replayer-mouse')?.classList.add('touch-device');
    r.service.send({ type: 'ADD_EVENT', payload: { event: e as never } });
  }

  takeLabels(): ClickLabel[] { return this.labels.take(); }

  private start() {
    this.skew = this.events[0].timestamp - this.origin;
    const r = new Replayer(this.events as never, {
      root: this.stage,
      speed: this.speed,
      skipInactive: false, // inactivity is skipped by the host from our own activity ranges (activity.ts)
      showWarning: false,
      triggerFocus: false,
      mouseTail: { duration: 400, lineCap: 'round', lineWidth: 2, strokeStyle: 'rgb(0 124 128 / .45)' }, // the accent, faint: the default is a thick red line, and red means an error here
      // rrweb's canvas replay adds allow-scripts to the inner iframe sandbox: never (SEC-07). CanvasPainter does it instead.
      UNSAFE_replayCanvas: false,
    });
    this.replayer = r;
    const painter = (this.painter = new CanvasPainter((id) => r.getMirror().getNode(id)));
    const paintShots = (e: object) => {
      for (const s of this.canvasShots.get(e) ?? []) { const img = parseImageDataUrl(s.url); if (img) painter.push(s.id, img); }
    };
    r.on('fullsnapshot-rebuilded', (e: unknown) => { painter.reset(); paintShots(e as object); });
    r.on('event-cast', (e: unknown) => {
      const ev = e as Ev;
      if (ev.type !== 3) return;
      paintShots(ev);
      const f = parseCanvasFrame(ev.data);
      if (f) painter.push(f.id, f.image);
    });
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
    if (this.isPlaying) r.play(0); // play was requested before the replayer existed
    this.remeasure();
  }

  private layout() {
    const w = this.replayer?.wrapper;
    if (!w || !this.size.w) return;
    if (!this.page) { fit(this.stage, w, this.size.w, this.size.h); return; }
    // Page view: the iframe gets the full document height (no inner scroll, fixed elements at their top-of-page place),
    // scaled to the stage width. The parent sizes the frame from the reported size and scrolls it with the heatmap.
    // Clicks are recorded relative to the document size (doc_w x doc_h), which can exceed the viewport (horizontal overflow).
    // Measure at the recorded viewport size: once expanded, the iframe viewport itself would keep the scroll size from shrinking.
    const f = this.replayer?.iframe;
    if (f) { f.style.width = `${this.size.w}px`; f.style.height = `${this.size.h}px`; }
    const doc = this.docSize(), cw = Math.max(this.size.w, doc.w), h = Math.max(this.size.h, doc.h);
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
  activity() { return this.acts; }
  context() { return this.ctx; }
  current() { return (this.replayer?.getCurrentTime() ?? 0) + this.skew; }
  loadedEnd() { return this.end; }
  playing() { return this.isPlaying; }
  waiting() { return this.stalled; }
  tick(now: number) { this.lastTick = now; }
  /**
   * A hidden tab suspends requestAnimationFrame, and rrweb's timer adds the whole absence to its clock on the first frame back (the replay
   * would fly through everything recorded meanwhile). When frames stopped for a while, restart the timer at the position it had.
   */
  resync(now: number) {
    if (this.isPlaying && this.replayer && now - this.lastTick > 250) this.replayer.play(this.replayer.getCurrentTime());
    this.lastTick = now;
  }
  destroy() { clearInterval(this.settle); this.ro?.disconnect(); this.painter?.destroy(); this.replayer?.destroy(); }
}

/** A touch move, or the start of a touch: rrweb then draws a finger instead of a mouse. */
const isTouch = (d: unknown) => { const x = d as { source?: number; type?: number } | undefined; return x?.source === 6 || (x?.source === 2 && x.type === 7); };

/**
 * Events from the first full snapshot on (with the Meta just before it, which carries the viewport): a replay started from a checkpoint
 * chunk can't apply the incremental events recorded before it. Unchanged when there is no full snapshot (rrweb then waits for one).
 */
export function fromSnapshot<E extends { type: number }>(evs: E[]): E[] {
  const i = evs.findIndex((e) => e.type === 2);
  if (i <= 0) return evs;
  let m = i - 1;
  while (m >= 0 && evs[m].type !== 4) m--;
  return m < 0 ? evs.slice(i) : [evs[m], ...evs.slice(i)];
}
