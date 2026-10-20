import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';

export interface ChartSeries { name: string; values: number[] }

const PAD = { l: 44, r: 12, t: 10, b: 24 }, H = 220, TWEEN_MS = 250;

/** Round step so axes read 0, 50, 100... */
export function niceStep(max: number, intervals = 4): number {
  if (max <= 0) return 1;
  const raw = max / intervals, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** Linear resample of `a` onto `n` points (for interpolating between periods with different lengths). */
export function resample(a: number[], n: number): number[] {
  if (!a.length) return Array(n).fill(0);
  if (a.length === 1 || n === 1) return Array(n).fill(a[0]);
  return Array.from({ length: n }, (_, j) => {
    const x = (j * (a.length - 1)) / (n - 1), i = Math.floor(x), f = x - i;
    return a[i] + ((a[Math.min(i + 1, a.length - 1)] - a[i]) * f);
  });
}

/**
 * Line chart card (hand-rolled SVG, no dependency). Frame and axes render immediately; a thin bar runs at the top while
 * `loading`; the line draws in 400ms on its first appearance only; later data changes interpolate over 250ms;
 * the tooltip fades in 100ms and follows pointer or arrow keys.
 */
@Component({
  selector: 'st-chart-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h3>{{ title() }}</h3>
      @if (series().length > 1) {
        <ul class="legend small">@for (s of series(); track s.name; let i = $index) { <li><i [style.background]="color(i)"></i>{{ s.name }}</li> }</ul>
      }
    </header>
    <div class="progress" [class.on]="loading()" role="progressbar" [attr.aria-busy]="loading()" [attr.aria-label]="loading() ? t('chart.loading') : null"><span></span></div>
    <div class="plot" #plot>
      <svg [attr.width]="width()" [attr.height]="height" role="img" tabindex="0" [attr.aria-label]="title()"
        (pointermove)="move($event)" (pointerleave)="active.set(null)" (keydown)="key($event)" (blur)="active.set(null)">
        @for (tk of ticks(); track tk.v) {
          <line [attr.x1]="pad.l" [attr.x2]="width() - pad.r" [attr.y1]="tk.y" [attr.y2]="tk.y" class="grid" />
          <text [attr.x]="pad.l - 8" [attr.y]="tk.y + 4" text-anchor="end" class="axis num">{{ fmt()(tk.v) }}</text>
        }
        @for (xl of xLabels(); track xl.i) { <text [attr.x]="xl.x" [attr.y]="height - 6" text-anchor="middle" class="axis">{{ xl.text }}</text> }
        @for (p of paths(); track $index; let i = $index) {
          <path [attr.d]="p" pathLength="1" [style.stroke]="color(i)" [class.draw]="drawing()" class="line" />
        }
        @if (active() !== null) {
          <line [attr.x1]="ax()" [attr.x2]="ax()" [attr.y1]="pad.t" [attr.y2]="height - pad.b" class="guide" />
          @for (d of dots(); track $index; let i = $index) { <circle [attr.cx]="ax()" [attr.cy]="d" r="4" [style.fill]="color(i)" class="dot" /> }
        }
      </svg>
      <div class="tip small" [class.show]="active() !== null" [style.transform]="'translate(' + tipX() + 'px, 8px)'" aria-hidden="true">
        @if (active() !== null) {
          <strong>{{ labels()[active()!] }}</strong>
          @for (s of series(); track s.name; let i = $index) { <div class="num"><i [style.background]="color(i)"></i>{{ s.name }} <b>{{ fmt()(s.values[active()!] ?? 0) }}</b></div> }
        }
      </div>
      <span class="sr-only" aria-live="polite">{{ announce() }}</span>
    </div>
  `,
  styles: `
    :host { position: relative; display: block; overflow: hidden; background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-card); box-shadow: var(--elev-1); padding: var(--sp-4); }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: var(--sp-3); flex-wrap: wrap; margin-bottom: var(--sp-3); }
    .legend { display: flex; gap: var(--sp-3); list-style: none; margin: 0; padding: 0; color: var(--text-2); }
    i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
    .progress { position: absolute; inset: 0 0 auto 0; height: 2px; overflow: hidden; opacity: 0; transition: opacity var(--dur-fast) linear; }
    .progress.on { opacity: 1; }
    .progress span { display: block; height: 100%; background: linear-gradient(90deg, transparent, var(--primary), transparent); transform: translateX(-100%); animation: var(--shimmer); }
    .plot { position: relative; min-width: 0; }
    svg { display: block; overflow: visible; touch-action: pan-y; }
    svg:focus-visible { outline-offset: 4px; border-radius: 4px; }
    .grid { stroke: var(--border); stroke-width: 1; } .guide { stroke: var(--border-strong); stroke-width: 1; stroke-dasharray: 3 3; }
    .axis { fill: var(--text-2); font-size: 12px; } .num { font-variant-numeric: tabular-nums; }
    .line { fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    .draw { animation: st-draw var(--dur-slow) var(--ease) backwards; }
    .dot { stroke: var(--surface); stroke-width: 2; }
    .tip { position: absolute; top: 0; left: 0; pointer-events: none; opacity: 0; transition: opacity 100ms linear; min-width: 120px; padding: var(--sp-2) var(--sp-3);
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-control); box-shadow: var(--elev-2); }
    .tip.show { opacity: 1; }
    @keyframes st-draw { from { stroke-dasharray: 1; stroke-dashoffset: 1; } to { stroke-dasharray: 1; stroke-dashoffset: 0; } }
  `,
})
export class ChartCard {
  readonly title = input.required<string>();
  readonly labels = input<string[]>([]);
  readonly series = input<ChartSeries[]>([]);
  readonly loading = input(false);
  readonly formatter = input<((v: number) => string) | null>(null);

  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  private readonly settings = inject(Settings);
  private readonly plot = viewChild.required<ElementRef<HTMLElement>>('plot');
  protected readonly pad = PAD;
  protected readonly height = H;
  protected readonly width = signal(600);
  protected readonly active = signal<number | null>(null);
  protected readonly drawing = signal(false);
  /** values currently drawn (animated towards `series`) */
  private readonly shown = signal<number[][]>([]);
  private raf = 0;

  protected readonly fmt = computed(() => this.formatter() ?? this.i18n.number);
  private readonly max = computed(() => Math.max(0, ...this.shown().flat()));
  private readonly step = computed(() => niceStep(this.max()));
  private readonly top = computed(() => Math.max(this.step(), Math.ceil(this.max() / this.step()) * this.step()));
  private y = (v: number) => PAD.t + (1 - v / this.top()) * (H - PAD.t - PAD.b);
  private readonly n = computed(() => Math.max(1, ...this.shown().map((s) => s.length), this.labels().length));
  private x = (i: number) => PAD.l + (this.n() < 2 ? 0 : (i / (this.n() - 1)) * (this.width() - PAD.l - PAD.r));

  protected readonly ticks = computed(() => Array.from({ length: Math.round(this.top() / this.step()) + 1 }, (_, k) => ({ v: k * this.step(), y: this.y(k * this.step()) })));
  protected readonly xLabels = computed(() => {
    const L = this.labels(), want = Math.max(2, Math.floor(this.width() / 110)), every = Math.max(1, Math.ceil(L.length / want));
    return L.flatMap((text, i) => (i % every === 0 ? [{ i, text, x: this.x(i) }] : []));
  });
  protected readonly paths = computed(() => this.shown().map((v) => v.map((val, i) => `${i ? 'L' : 'M'}${this.x(i).toFixed(1)} ${this.y(val).toFixed(1)}`).join('')));
  protected readonly ax = computed(() => this.x(this.active() ?? 0));
  protected readonly dots = computed(() => this.shown().map((v) => this.y(v[this.active() ?? 0] ?? 0)));
  protected readonly tipX = computed(() => Math.min(Math.max(this.ax() + 12, 0), this.width() - 130));
  protected readonly announce = computed(() => {
    const i = this.active();
    return i === null ? '' : `${this.labels()[i] ?? i}: ${this.series().map((s) => `${s.name} ${this.fmt()(s.values[i] ?? 0)}`).join(', ')}`;
  });

  constructor() {
    afterNextRender(() => {
      const el = this.plot().nativeElement;
      const ro = new ResizeObserver(() => this.width.set(Math.max(240, Math.floor(el.clientWidth))));
      ro.observe(el);
      inject(DestroyRef).onDestroy(() => ro.disconnect());
    });
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.raf));

    let first = true;
    effect(() => {
      const target = this.series().map((s) => s.values);
      untracked(() => {
        cancelAnimationFrame(this.raf);
        const had = this.shown().some((s) => s.length);
        const has = target.some((s) => s.length);
        if (has && first) { first = false; this.drawing.set(true); }
        if (!had || !has || this.settings.reducedMotion()) { this.shown.set(target); return; }
        const from = target.map((t, i) => resample(this.shown()[i] ?? [], t.length));
        const t0 = performance.now();
        const tick = (now: number) => {
          const p = Math.min(1, (now - t0) / TWEEN_MS), e = 1 - (1 - p) ** 3;
          this.shown.set(target.map((t, i) => t.map((v, j) => from[i][j] + (v - from[i][j]) * e)));
          if (p < 1) this.raf = requestAnimationFrame(tick);
        };
        this.raf = requestAnimationFrame(tick);
      });
    });
  }

  protected color(i: number): string { return `var(--series-${(i % 6) + 1})`; }

  protected move(e: PointerEvent): void {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect(), n = this.n();
    const f = (e.clientX - r.left - PAD.l) / Math.max(1, this.width() - PAD.l - PAD.r);
    this.active.set(Math.min(n - 1, Math.max(0, Math.round(f * (n - 1)))));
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
