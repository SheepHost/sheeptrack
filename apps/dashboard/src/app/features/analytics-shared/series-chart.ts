import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { areaPath, barPath, domainTicks, lerp, linePath, lonePoints, niceDomain, niceStep, plotted, pointX, resample, runs } from './series-chart.logic';

export { barPath, niceStep, resample };

/** `total`: the server's figure for the whole period (unique visitors, an average...), which is not the sum of the buckets. */
export interface Serie { name: string; values: (number | null)[]; dashed?: boolean; total?: number | null }
export interface ChartAnnotation { index: number; text: string }

const PAD = { l: 44, r: 12, t: 12, b: 26 }, TWEEN_MS = 250;

/** Colour of series `i` when the view's accent is palette slot `accent` (1-6): order is fixed, never cycled by data. */
export const seriesColor = (i: number, accent = 1) => `var(--series-${((accent - 1 + i) % 6) + 1})`;

/**
 * Generic chart (line / area / bar) in hand-rolled SVG. Frame and axes render immediately; a thin bar runs while
 * `loading`; the line draws in 400ms on its first appearance only; later data interpolates over 250ms; the tooltip
 * fades in 100ms and follows the pointer or the arrow keys. Colours come from --series-N (light/dark aware).
 */
@Component({
  selector: 'st-series-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (series().length > 1) {
      <ul class="legend small">@for (s of series(); track $index; let i = $index) { <li><i [style.background]="color(i)" [class.dashed]="s.dashed"></i>{{ s.name }}</li> }</ul>
    }
    <div class="progress" [class.on]="loading()" role="progressbar" [attr.aria-busy]="loading()" [attr.aria-label]="loading() ? t('chart.loading') : null"><span></span></div>
    <div class="plot" #plot>
      <svg [attr.width]="width()" [attr.height]="height()" role="img" tabindex="0" [attr.aria-label]="label()"
        (pointermove)="move($event)" (pointerleave)="active.set(null)" (keydown)="key($event)" (blur)="active.set(null)">
        @for (tk of ticks(); track tk.v) {
          <line [attr.x1]="pad.l" [attr.x2]="width() - pad.r" [attr.y1]="tk.y" [attr.y2]="tk.y" class="grid" />
          <text [attr.x]="pad.l - 8" [attr.y]="tk.y + 4" text-anchor="end" class="axis num">{{ fmt()(tk.v) }}</text>
        }
        @for (xl of xLabels(); track xl.i) { <text [attr.x]="xl.x" [attr.y]="height() - 7" text-anchor="middle" class="axis">{{ xl.text }}</text> }
        @for (a of annotations(); track $index) {
          <line [attr.x1]="x(a.index)" [attr.x2]="x(a.index)" [attr.y1]="pad.t" [attr.y2]="height() - pad.b" class="note" />
          <path [attr.d]="'M' + (x(a.index) - 4) + ' ' + pad.t + 'h8l-4 6z'" class="note-flag" />
        }
        @if (kind() === 'bar') {
          @for (b of bars(); track $index) { <path [attr.d]="b.d" [style.fill]="color(b.s)" [class.dim]="active() !== null && active() !== b.i" class="bar" /> }
        } @else {
          @if (kind() === 'area') {
            @for (a of areas(); track $index; let i = $index) { <path [attr.d]="a" [style.fill]="color(i)" class="area" /> }
          }
          @for (p of paths(); track $index; let i = $index) {
            <path [attr.d]="p" [attr.pathLength]="series()[i]?.dashed ? null : 1" [style.stroke]="color(i)" [class.draw]="drawing() && !series()[i]?.dashed" [class.dashed]="series()[i]?.dashed" class="line" />
          }
          @for (l of lone(); track $index) { <circle [attr.cx]="l.x" [attr.cy]="l.y" r="3.5" [style.fill]="color(l.s)" class="lone" /> }
        }
        @if (active() !== null) {
          <line [attr.x1]="ax()" [attr.x2]="ax()" [attr.y1]="pad.t" [attr.y2]="height() - pad.b" class="guide" />
          @if (kind() !== 'bar') { @for (d of dots(); track $index; let i = $index) { @if (d !== null) { <circle [attr.cx]="ax()" [attr.cy]="d" r="4" [style.fill]="color(i)" class="dot" /> } } }
        }
      </svg>
      <div class="tip small" [class.show]="active() !== null" [style.transform]="'translate(' + tipX() + 'px, 8px)'" aria-hidden="true">
        @if (active() !== null) {
          <strong>{{ labels()[active()!] }}</strong>
          @for (s of series(); track $index; let i = $index) { <div class="num"><i [style.background]="color(i)" [class.dashed]="s.dashed"></i>{{ s.name }} <b>{{ show(s.values[active()!]) }}</b></div> }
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
    :host { position: relative; display: block; min-width: 0; }
    .legend { display: flex; gap: var(--sp-3); flex-wrap: wrap; list-style: none; margin: 0 0 var(--sp-2); padding: 0; color: var(--text-2); }
    i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: var(--sp-2); }
    i.dashed { width: 16px; height: 0; border-radius: 0; background: none !important; border-top: 2px dashed currentColor; vertical-align: middle; }
    .progress { position: absolute; inset: 0 0 auto 0; height: 2px; overflow: hidden; opacity: 0; transition: opacity var(--dur-fast) linear; }
    .progress.on { opacity: 1; }
    .progress span { display: block; height: 100%; background: linear-gradient(90deg, transparent, var(--primary), transparent); transform: translateX(-100%); animation: var(--shimmer); }
    .plot { position: relative; min-width: 0; }
    svg { display: block; overflow: visible; touch-action: pan-y; }
    svg:focus-visible { outline-offset: 4px; border-radius: 4px; }
    .grid { stroke: var(--border); stroke-width: 1; opacity: .7; } .guide { stroke: var(--border-strong); stroke-width: 1; stroke-dasharray: 3 3; }
    .note { stroke: var(--text-2); stroke-width: 1; stroke-dasharray: 2 3; opacity: .7; } .note-flag { fill: var(--text-2); }
    .axis { fill: var(--text-2); font-size: 12px; } .num { font-variant-numeric: tabular-nums; }
    .line { fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .line.dashed { stroke-width: 1.5; stroke-dasharray: 4 4; }
    .area { opacity: .12; stroke: none; }
    .bar { stroke: none; transition: opacity var(--dur-instant) linear; } .bar.dim { opacity: .45; }
    .draw { animation: st-draw var(--dur-slow) var(--ease) backwards; }
    .lone { stroke: none; }
    .dot { stroke: var(--surface); stroke-width: 2; }
    .tip { position: absolute; top: 0; left: 0; pointer-events: none; opacity: 0; transition: opacity 100ms linear; min-width: 120px; max-width: 240px; padding: var(--sp-2) var(--sp-3); z-index: 2;
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-control); box-shadow: var(--elev-2); }
    .tip.show { opacity: 1; } .note-text { color: var(--text-2); margin-top: var(--sp-1); }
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
  /** Palette slot (1-6) of the view's accent colour: first series uses it. */
  readonly accent = input(1);
  readonly annotations = input<ChartAnnotation[]>([]);
  readonly height = input(220);

  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  private readonly settings = inject(Settings);
  private readonly plot = viewChild.required<ElementRef<HTMLElement>>('plot');
  protected readonly pad = PAD;
  protected readonly width = signal(600);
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
    return L.flatMap((text, i) => (i % every === 0 ? [{ i, text, x: this.x(i) }] : []));
  });
  private readonly runs = computed(() => this.shown().map((v) => runs(v.map((_, i) => this.x(i)), v.map((val) => (Number.isNaN(val) ? val : this.y(val))))));
  protected readonly paths = computed(() => this.runs().map((r) => linePath(r)));
  protected readonly lone = computed(() => this.runs().flatMap((r, s) => lonePoints(r).map((p) => ({ ...p, s }))));
  protected readonly areas = computed(() => this.runs().map((r) => areaPath(r, this.y(0))));
  protected readonly bars = computed(() => {
    const S = this.shown(), n = this.n(), base = this.y(0), slot = (this.width() - PAD.l - PAD.r) / n;
    const group = Math.max(2, slot - Math.min(8, slot * 0.25)), bw = Math.max(1, (group - 2 * (S.length - 1)) / S.length);
    return S.flatMap((v, s) => v.map((val, i) => ({ s, i, d: barPath(PAD.l + i * slot + (slot - group) / 2 + s * (bw + 2), this.y(val), bw, base) })));
  });
  protected readonly ax = computed(() => this.x(this.active() ?? 0));
  protected readonly dots = computed(() => this.shown().map((v) => { const val = v[this.active() ?? 0]; return val === undefined || Number.isNaN(val) ? null : this.y(val); }));
  protected readonly tipX = computed(() => Math.min(Math.max(this.ax() + 12, 0), this.width() - 150));
  protected readonly notesAt = computed(() => this.annotations().filter((a) => a.index === this.active()));
  protected readonly announce = computed(() => {
    const i = this.active();
    return i === null ? '' : `${this.labels()[i] ?? i}: ${this.series().map((s) => `${s.name} ${this.show(s.values[i])}`).join(', ')}`;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.plot().nativeElement;
      const ro = new ResizeObserver(() => this.width.set(Math.max(240, Math.floor(el.clientWidth))));
      ro.observe(el);
      destroyRef.onDestroy(() => ro.disconnect());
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

  /** Comparison series (previous period) are a neutral grey dashed line, never one more hue. */
  protected color(i: number): string { return this.series()[i]?.dashed ? 'var(--text-2)' : seriesColor(i, this.accent()); }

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
