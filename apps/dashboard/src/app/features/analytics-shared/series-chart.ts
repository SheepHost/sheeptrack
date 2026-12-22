import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { areaPath, barPath, domainTicks, edgeLabel, lerp, linePath, lonePoints, niceDomain, niceStep, noteLabels, plotted, pointX, resample, runs, smoothPath } from './series-chart.logic';

export { barPath, niceStep, resample };

/** `total`: the server's figure for the whole period (unique visitors, an average...), which is not the sum of the buckets. */
export interface Serie { name: string; values: (number | null)[]; dashed?: boolean; total?: number | null }
export interface ChartAnnotation { index: number; text: string }

const PAD = { l: 44, r: 12, t: 12, b: 26 }, TWEEN_MS = 250, MAX_POINTS = 14;
let chartUid = 0;

/** Colour of series `i`: the first series is always the accent (series-1, teal), later ones follow the palette order. */
export const seriesColor = (i: number) => `var(--series-${(i % 6) + 1})`;

/**
 * Generic chart (line / area / bar) in hand-rolled SVG. Frame and axes render immediately; a thin bar runs while
 * `loading`; the line draws in 400ms on its first appearance only; later data interpolates over 250ms; the tooltip
 * (a small glass card) fades in 100ms and follows the pointer or the arrow keys, and the hovered bucket's axis label turns bold.
 * Colours come from --series-N (light/dark aware); a dashed comparison series is --series-prev. Areas fade to transparent.
 */
@Component({
  selector: 'st-series-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (series().length > 1) {
      <ul class="legend small">@for (s of series(); track $index; let i = $index) { <li><i [style.color]="color(i)" [class.dashed]="s.dashed" [class.sq]="kind() === 'bar'"></i>{{ s.name }}</li> }</ul>
    }
    <div class="progress" [class.on]="loading()" role="progressbar" [attr.aria-busy]="loading()" [attr.aria-label]="loading() ? t('chart.loading') : null"><span></span></div>
    <div class="plot" #plot>
      <svg [attr.width]="width()" [attr.height]="height()" role="img" tabindex="0" [attr.aria-label]="label()"
        (pointermove)="move($event)" (pointerleave)="active.set(null)" (keydown)="key($event)" (blur)="active.set(null)">
        @if (kind() === 'area') {
          <!-- the fill fades from the line down to the baseline: one vertical gradient per series, ids unique to this chart -->
          <defs>
            @for (s of series(); track $index; let i = $index) {
              <linearGradient [attr.id]="gid + '-' + i" gradientUnits="userSpaceOnUse" x1="0" x2="0" [attr.y1]="pad.t" [attr.y2]="height() - pad.b">
                <stop offset="0" [style.stop-color]="color(i)" stop-opacity="0.36" /><stop offset="0.6" [style.stop-color]="color(i)" stop-opacity="0.1" /><stop offset="1" [style.stop-color]="color(i)" stop-opacity="0" />
              </linearGradient>
            }
          </defs>
        }
        @for (tk of ticks(); track tk.v) {
          <line [attr.x1]="pad.l" [attr.x2]="width() - pad.r" [attr.y1]="tk.y" [attr.y2]="tk.y" class="grid" />
          <text [attr.x]="pad.l - 8" [attr.y]="tk.y + 4" text-anchor="end" class="axis num">{{ fmt()(tk.v) }}</text>
        }
        @for (xl of xLabels(); track xl.i) { <text [attr.x]="xl.x" [attr.y]="height() - 7" [attr.text-anchor]="xl.anchor" class="axis" [class.on]="xl.i === active()">{{ xl.text }}</text> }
        @for (a of annotations(); track $index) {
          <line [attr.x1]="x(a.index)" [attr.x2]="x(a.index)" [attr.y1]="pad.t" [attr.y2]="height() - pad.b" class="note" />
          <path [attr.d]="'M' + (x(a.index) - 4) + ' ' + pad.t + 'h8l-4 6z'" class="note-flag" />
        }
        @if (active() !== null) {
          <line [attr.x1]="ax()" [attr.x2]="ax()" [attr.y1]="pad.t" [attr.y2]="height() - pad.b" class="guide" [style.stroke]="guideColor()" />
        }
        @if (kind() === 'bar') {
          @for (b of bars(); track $index) { <path [attr.d]="b.d" [style.fill]="color(b.s)" [class.dim]="active() !== null && active() !== b.i" class="bar" /> }
        } @else {
          @if (kind() === 'area') {
            @for (a of areas(); track $index; let i = $index) { @if (!series()[i]?.dashed) { <path [attr.d]="a" [attr.fill]="'url(#' + gid + '-' + i + ')'" class="area" /> } }
          }
          @for (p of paths(); track $index; let i = $index) {
            <path [attr.d]="p" [attr.pathLength]="series()[i]?.dashed ? null : 1" [style.stroke]="color(i)" [class.draw]="drawing() && !series()[i]?.dashed" [class.dashed]="series()[i]?.dashed" class="line" />
          }
          @for (l of lone(); track $index) { <circle [attr.cx]="l.x" [attr.cy]="l.y" r="3.5" [style.fill]="color(l.s)" class="lone" /> }
          @for (p of marks(); track $index) { <circle [attr.cx]="p.x" [attr.cy]="p.y" r="3.5" [style.fill]="color(p.s)" class="dot" /> }
          @if (active() !== null) {
            @for (d of dots(); track $index; let i = $index) { @if (d !== null && !series()[i]?.dashed) { <circle [attr.cx]="ax()" [attr.cy]="d" r="5.5" [style.fill]="color(i)" class="dot on" /> } }
          }
        }
        @for (n of noteTexts(); track $index) { <text [attr.x]="n.x" [attr.y]="pad.t + 7" [attr.text-anchor]="n.anchor" class="note-lab">{{ n.text }}</text> }
      </svg>
      <div class="tip" #tip [class.show]="active() !== null" [class.solo]="solo() >= 0" [style.transform]="'translate(' + tipX() + 'px, 8px)'" aria-hidden="true">
        @if (active() !== null) {
          <div class="d">{{ labels()[active()!] }}</div>
          @if (solo() >= 0) {
            <!-- one current-period line (with or without its comparison): its value is the headline, comparisons sit under it -->
            <div class="v num">{{ show(series()[solo()]?.values?.[active()!]) }}</div>
            @for (s of series(); track $index; let i = $index) { @if (i !== solo()) { <div class="p num">{{ s.name }} <b>{{ show(s.values[active()!]) }}</b></div> } }
          } @else {
            @for (s of series(); track $index; let i = $index) { <div class="row num"><i [style.color]="color(i)" [class.dashed]="s.dashed" [class.sq]="kind() === 'bar'"></i>{{ s.name }} <b>{{ show(s.values[active()!]) }}</b></div> }
          }
          @for (a of notesAt(); track $index) { <div class="note-text">{{ a.text }}</div> }
        }
      </div>
      <span class="sr-only" aria-live="polite">{{ announce() }}</span>
      <div class="sr-only"><table><caption>{{ label() }}</caption>
        <thead><tr><th></th>@for (s of series(); track $index) { <th>{{ s.name }}</th> }</tr></thead>
        <tbody>@for (l of labels(); track $index; let j = $index) { <tr><th>{{ l }}</th>@for (s of series(); track $index) { <td>{{ show(s.values[j]) }}</td> }</tr> }</tbody>
      </table></div>
    </div>
  `,
  styles: `
    /* --chart-bg: what the chart sits on (a card's --surface by default; a page can set --bg): the ring around the points matches it */
    :host { position: relative; display: block; min-width: 0; }
    .legend { display: flex; gap: var(--sp-2) var(--sp-5); flex-wrap: wrap; list-style: none; margin: 0 0 var(--sp-3); padding: 0; color: var(--text-2); font-weight: 500; }
    .legend li { display: inline-flex; align-items: center; }
    /* swatches: a short stroke of the line (dashed for a comparison), a rounded square for bars; colour comes in as 'color' */
    i { display: inline-block; flex: none; width: 16px; height: 0; margin-right: var(--sp-2); border-top: 2.5px solid currentColor; border-radius: 2px; vertical-align: middle; }
    i.dashed { border-top: 1.5px dashed currentColor; border-radius: 0; }
    i.sq { width: 8px; height: 8px; border: 0; border-radius: 2px; background: currentColor; }
    .progress { position: absolute; inset: 0 0 auto 0; height: 2px; overflow: hidden; opacity: 0; transition: opacity var(--dur-fast) linear; }
    .progress.on { opacity: 1; }
    .progress span { display: block; height: 100%; background: linear-gradient(90deg, transparent, var(--primary), transparent); transform: translateX(-100%); animation: var(--shimmer); }
    .plot { position: relative; min-width: 0; }
    svg { display: block; overflow: visible; touch-action: pan-y; }
    svg:focus-visible { outline-offset: 4px; border-radius: 4px; }
    .grid { stroke: var(--border); stroke-width: 1; }
    .guide { stroke-width: 1; stroke-opacity: .45; }
    .note-lab { fill: var(--text); font-size: var(--fs-12); font-weight: 600; letter-spacing: var(--track-12); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; stroke-linejoin: round; }
    .note { stroke: var(--text-2); stroke-width: 1; stroke-dasharray: 2 3; opacity: .7; } .note-flag { fill: var(--text-2); }
    .axis { fill: var(--text-2); font-size: var(--fs-12); font-weight: 500; letter-spacing: var(--track-12); } .num { font-variant-numeric: tabular-nums; }
    .axis.on { fill: var(--text); font-weight: 650; }
    .line { fill: none; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
    .line.dashed { stroke-width: 1.5; stroke-dasharray: 4 5; }
    .area { stroke: none; }
    .bar { stroke: none; transition: opacity var(--dur-instant) linear; } .bar.dim { opacity: .45; }
    .draw { animation: st-draw var(--dur-slow) var(--ease) backwards; }
    .lone { stroke: none; }
    .dot { stroke: var(--chart-bg, var(--surface)); stroke-width: 2.5; }
    .dot.on { stroke-width: 3; }
    /* tooltip: a small Liquid Glass card (opaque under reduced transparency or more contrast, through the tokens) */
    .tip { position: absolute; top: 0; left: 0; pointer-events: none; opacity: 0; transition: opacity 100ms linear; min-width: 132px; max-width: 260px; padding: 10px 14px 11px; z-index: 2;
      font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: var(--track-13); color: var(--text);
      background: var(--glass-bg); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
      border-radius: 16px; box-shadow: inset 0 1px 0 var(--glass-edge), var(--elev-2); }
    .tip.show { opacity: 1; }
    .tip .d { font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); font-weight: 500; color: var(--glass-text-2); }
    .tip .v { font-size: 20px; line-height: 1.2; font-weight: 650; letter-spacing: -0.02em; margin: 1px 0 2px; }
    .tip .p { font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); font-weight: 500; color: var(--glass-text-2); }
    .tip .p b { color: var(--text); font-weight: 600; }
    .tip .row { display: flex; align-items: center; gap: var(--sp-1); margin-top: 2px; } .tip .row b { margin-left: auto; padding-left: var(--sp-3); font-weight: 650; }
    .tip .row i { margin-right: var(--sp-1); }
    .note-text { color: var(--glass-text-2); margin-top: var(--sp-1); }
    @media (prefers-contrast: more) { .tip { border: 1px solid var(--border); } }
    @keyframes st-draw { from { stroke-dasharray: 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1; stroke-dashoffset: 0; } }
  `,
})
export class SeriesChart {
  readonly label = input('');
  readonly labels = input<string[]>([]);
  readonly series = input<Serie[]>([]);
  readonly kind = input<'line' | 'area' | 'bar'>('line');
  readonly loading = input(false);
  readonly formatter = input<((v: number) => string) | null>(null);
  readonly annotations = input<ChartAnnotation[]>([]);
  readonly height = input(220);
  /** Lines (and areas) as monotone curves: smooth without ever overshooting a value. Straight segments by default. */
  readonly smooth = input(false);
  /** A dot on every value of the solid lines, while there are few enough of them to stay readable (14 at most). */
  readonly points = input(false);

  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  private readonly settings = inject(Settings);
  private readonly plot = viewChild.required<ElementRef<HTMLElement>>('plot');
  private readonly tip = viewChild.required<ElementRef<HTMLElement>>('tip');
  /** Prefix of this chart's gradient ids (several charts share a page). */
  protected readonly gid = `st-chart-${++chartUid}`;
  protected readonly pad = PAD;
  protected readonly width = signal(600);
  /** Measured width of the tooltip, so it can flip to the left of the guide near the right edge. */
  private readonly tipW = signal(160);
  protected readonly active = signal<number | null>(null);
  protected readonly drawing = signal(false);
  private readonly shown = signal<number[][]>([]);
  private raf = 0;

  protected readonly fmt = computed(() => this.formatter() ?? this.i18n.number);
  /** A value as shown to the reader: a dash for an empty bucket (an average of nothing is not 0). */
  protected show(v: number | null | undefined): string { return Number.isFinite(v) ? this.fmt()(v as number) : '–'; }
  /** The axis holds 0 and every value, negative ones included. */
  private readonly domain = computed(() => niceDomain(this.shown().flat()));
  private y = (v: number) => { const d = this.domain(); return PAD.t + ((d.hi - v) / (d.hi - d.lo)) * (this.height() - PAD.t - PAD.b); };
  private readonly n = computed(() => Math.max(1, ...this.shown().map((s) => s.length), this.labels().length));
  private readonly band = computed(() => this.kind() === 'bar');
  protected x = (i: number) => pointX(i, this.n(), PAD.l, this.width() - PAD.l - PAD.r, this.band());

  protected readonly ticks = computed(() => domainTicks(this.domain()).map((v) => ({ v, y: this.y(v) })));
  protected readonly xLabels = computed(() => {
    const L = this.labels(), want = Math.max(2, Math.floor(this.width() / 90)), every = Math.max(1, Math.ceil(L.length / want));
    return L.flatMap((text, i) => (i % every === 0 ? [{ i, text, ...edgeLabel(this.x(i), text, this.width()) }] : []));
  });
  private readonly runs = computed(() => this.shown().map((v) => runs(v.map((_, i) => this.x(i)), v.map((val) => (Number.isNaN(val) ? val : this.y(val))))));
  protected readonly paths = computed(() => this.runs().map((r) => (this.smooth() ? smoothPath(r) : linePath(r))));
  protected readonly lone = computed(() => this.runs().flatMap((r, s) => lonePoints(r).map((p) => ({ ...p, s }))));
  protected readonly areas = computed(() => this.runs().map((r) => areaPath(r, this.y(0), this.smooth())));
  /** Dots on every value of the solid lines (`points`), skipped when the buckets are too many; lone points already have theirs. */
  protected readonly marks = computed(() => {
    if (!this.points() || this.n() > MAX_POINTS) return [];
    return this.runs().flatMap((r, s) => (this.series()[s]?.dashed ? [] : r.filter((run) => run.length > 1).flat().map((p) => ({ ...p, s }))));
  });
  /** Index of the only solid series (a current period, with or without its dashed comparison), else -1: the tooltip then makes its value the headline. */
  protected readonly solo = computed(() => {
    if (this.kind() === 'bar') return -1;
    const solid = this.series().flatMap((s, i) => (s.dashed ? [] : [i]));
    return solid.length === 1 ? solid[0] : -1;
  });
  /** The hover guide takes the colour of the line it reads (faint); several lines share a neutral guide. */
  protected readonly guideColor = computed(() => (this.solo() >= 0 ? this.color(this.solo()) : 'var(--border-strong)'));
  protected readonly bars = computed(() => {
    const S = this.shown(), n = this.n(), base = this.y(0), slot = (this.width() - PAD.l - PAD.r) / n;
    const group = Math.max(2, slot - Math.min(8, slot * 0.25)), bw = Math.max(1, (group - 2 * (S.length - 1)) / S.length);
    return S.flatMap((v, s) => v.map((val, i) => ({ s, i, d: barPath(PAD.l + i * slot + (slot - group) / 2 + s * (bw + 2), this.y(val), bw, base) })));
  });
  protected readonly ax = computed(() => this.x(this.active() ?? 0));
  protected readonly dots = computed(() => this.shown().map((v) => { const val = v[this.active() ?? 0]; return val === undefined || Number.isNaN(val) ? null : this.y(val); }));
  /** Right of the guide; flipped to its left when it would cross the right edge, never past the left one. */
  protected readonly tipX = computed(() => {
    const ax = this.ax(), w = this.tipW();
    return ax + 12 + w <= this.width() ? ax + 12 : Math.max(0, Math.min(ax - 12 - w, this.width() - w));
  });
  protected readonly noteTexts = computed(() => noteLabels(this.annotations().map((a) => ({ x: this.x(a.index), text: a.text })), PAD.l, this.width() - PAD.r));
  protected readonly notesAt = computed(() => this.annotations().filter((a) => a.index === this.active()));
  protected readonly announce = computed(() => {
    const i = this.active();
    return i === null ? '' : `${this.labels()[i] ?? i}: ${this.series().map((s) => `${s.name} ${this.show(s.values[i])}`).join(', ')}`;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.plot().nativeElement, tip = this.tip().nativeElement;
      const ro = new ResizeObserver(() => this.width.set(Math.max(240, Math.floor(el.clientWidth))));
      ro.observe(el);
      const rt = new ResizeObserver(() => { if (tip.offsetWidth) this.tipW.set(tip.offsetWidth); });
      rt.observe(tip);
      destroyRef.onDestroy(() => { ro.disconnect(); rt.disconnect(); });
    });
    destroyRef.onDestroy(() => cancelAnimationFrame(this.raf));

    let first = true;
    effect(() => {
      const target = this.series().map((s) => s.values.map(plotted));
      untracked(() => {
        cancelAnimationFrame(this.raf);
        const had = this.shown().some((s) => s.length), has = target.some((s) => s.length);
        if (has && first) { first = false; this.drawing.set(true); }
        if (!had || !has || this.settings.reducedMotion()) { this.shown.set(target); return; }
        const from = target.map((t, i) => resample(this.shown()[i] ?? [], t.length));
        const t0 = performance.now();
        const tick = (now: number) => {
          const p = Math.min(1, (now - t0) / TWEEN_MS), e = 1 - (1 - p) ** 3;
          this.shown.set(target.map((t, i) => t.map((v, j) => lerp(from[i][j], v, e))));
          if (p < 1) this.raf = requestAnimationFrame(tick);
        };
        this.raf = requestAnimationFrame(tick);
      });
    });
  }

  /** Comparison series (previous period) are a neutral grey dashed line (--series-prev), never one more hue. */
  /** Solid series take the palette in order (the first one is the accent), whatever comparison lines sit between them. */
  protected color(i: number): string {
    const s = this.series();
    if (s[i]?.dashed) return 'var(--series-prev, var(--text-2))';
    let solid = 0;
    for (let k = 0; k < i; k++) if (!s[k]?.dashed) solid++;
    return seriesColor(solid);
  }

  protected move(e: PointerEvent): void {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect(), n = this.n(), w = Math.max(1, this.width() - PAD.l - PAD.r);
    const f = (e.clientX - r.left - PAD.l) / w;
    this.active.set(Math.min(n - 1, Math.max(0, this.band() ? Math.floor(f * n) : Math.round(f * (n - 1)))));
  }

  protected key(e: KeyboardEvent): void {
    const n = this.n(), cur = this.active() ?? -1;
    const next = e.key === 'ArrowRight' ? Math.min(n - 1, cur + 1) : e.key === 'ArrowLeft' ? Math.max(0, cur < 0 ? 0 : cur - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (e.key === 'Escape') this.active.set(null);
    if (next === null) return;
    e.preventDefault();
    this.active.set(next);
  }
}
