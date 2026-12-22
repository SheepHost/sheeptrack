import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ExperimentAnalysis } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { seriesColor } from '../analytics-shared/series-chart';
import { clipLabel, forest, rateBars } from './exp.model';

/** viewBox width: close to the rendered width of a chart column (about 300-380px), so 12 user units stay about 12px on screen. */
const W = 300, LABEL = 88, RIGHT = 56, ROW = 34;
const BAR_X = LABEL, BAR_W = W - LABEL - RIGHT;

/**
 * Hand-rolled SVG charts: conversion rate, interval of the difference (forest plot), Bayesian P(best).
 * The control is the grey comparison (--series-prev), the tested variants take the accent then the palette, as in every chart.
 * Interval lines are --text-2; a significant difference is a filled accent dot, a non-significant one a hollow dot (shape, not colour alone).
 */
@Component({
  selector: 'st-exp-charts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <figure>
      <figcaption>{{ t('exp.chart.rate') }}</figcaption>
      <svg [attr.viewBox]="'0 0 ' + W + ' ' + h(rates().length)" role="img" [attr.aria-label]="t('exp.chart.rate')">
        @for (r of rates(); track r.variant; let i = $index) {
          <text class="lbl" [attr.x]="0" [attr.y]="i * ROW + 20">{{ clip(r.variant) }}<title>{{ r.variant }}</title></text>
          <rect class="bar" [attr.x]="BAR_X" [attr.y]="i * ROW + 8" [attr.width]="BAR_W" height="16" rx="4" [style.transform]="'scaleX(' + r.w + ')'" [style.fill]="color(r.variant)" />
          <text class="val num" [attr.x]="W" [attr.y]="i * ROW + 20" text-anchor="end">{{ pct(r.rate) }}</text>
        }
      </svg>
    </figure>

    @if (fo(); as f) {
      <figure>
        <figcaption>{{ t('exp.chart.ci', { c: control(), n: level() }) }}</figcaption>
        <svg [attr.viewBox]="'0 0 ' + W + ' ' + (h(f.rows.length) + 16)" role="img" [attr.aria-label]="t('exp.chart.ci', { c: control(), n: level() })">
          <line class="zero" [attr.x1]="BAR_X + f.zero * BAR_W" [attr.x2]="BAR_X + f.zero * BAR_W" y1="0" [attr.y2]="h(f.rows.length)" />
          @for (r of f.rows; track r.variant; let i = $index) {
            <text class="lbl" x="0" [attr.y]="i * ROW + 21">{{ clip(r.variant) }}<title>{{ r.variant }}</title></text>
            <line class="ci" [attr.x1]="BAR_X + r.lo * BAR_W" [attr.x2]="BAR_X + r.hi * BAR_W" [attr.y1]="i * ROW + 17" [attr.y2]="i * ROW + 17" />
            <circle class="mid" [class.sig]="r.significant" [attr.cx]="BAR_X + r.mid * BAR_W" [attr.cy]="i * ROW + 17" r="5" />
          }
          <text class="axis num" [attr.x]="BAR_X" [attr.y]="h(f.rows.length) + 12">{{ pct(f.min) }}</text>
          <text class="axis num" [attr.x]="BAR_X + BAR_W" [attr.y]="h(f.rows.length) + 12" text-anchor="end">{{ pct(f.max) }}</text>
        </svg>
      </figure>
    }

    <figure>
      <figcaption>{{ t('exp.chart.bayes') }}</figcaption>
      <svg [attr.viewBox]="'0 0 ' + W + ' ' + h(a().variants.length)" role="img" [attr.aria-label]="t('exp.chart.bayes')">
        @for (v of a().variants; track v.variant; let i = $index) {
          <text class="lbl" x="0" [attr.y]="i * ROW + 20">{{ clip(v.variant) }}<title>{{ v.variant }}</title></text>
          <rect class="track" [attr.x]="BAR_X" [attr.y]="i * ROW + 8" [attr.width]="BAR_W" height="16" rx="4" />
          <rect class="bar" [attr.x]="BAR_X" [attr.y]="i * ROW + 8" [attr.width]="BAR_W" height="16" rx="4" [style.transform]="'scaleX(' + v.bayesian.probBest + ')'" [style.fill]="color(v.variant)" />
          <text class="val num" [attr.x]="W" [attr.y]="i * ROW + 20" text-anchor="end">{{ pct(v.bayesian.probBest, 0) }}</text>
        }
      </svg>
    </figure>
  `,
  styles: `
    /* 280px columns: two charts per row next to the sidebar (1024), three on a wide screen. The 300-unit drawings scale by 1.07 at most,
       so their 12px labels stay 12-13px whatever the width. */
    :host { display: grid; gap: var(--sp-5); grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); }
    figure { margin: 0; display: grid; gap: var(--sp-2); }
    figcaption { font-weight: 600; font-size: var(--fs-13); }
    svg { width: 100%; max-width: 320px; height: auto; overflow: visible; }
    text { fill: var(--text); font: 500 12px var(--font-ui); } .val, .axis { fill: var(--text-2); font-variant-numeric: tabular-nums; }
    .bar { transform-box: fill-box; transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
    .track { fill: var(--surface-2); }
    .zero { stroke: var(--border-strong); stroke-dasharray: 3 3; }
    .ci { stroke: var(--text-2); stroke-width: 3; stroke-linecap: round; }
    .mid { fill: var(--surface); stroke: var(--text-2); stroke-width: 2; } .mid.sig { fill: var(--primary); stroke: var(--primary); }
  `,
})
export class ExpCharts {
  readonly a = input.required<ExperimentAnalysis>();
  /** Confidence level of the intervals, as text. */
  readonly level = input('95');
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly W = W; protected readonly ROW = ROW; protected readonly BAR_X = BAR_X; protected readonly BAR_W = BAR_W;
  protected readonly control = computed(() => this.a().control);
  protected readonly rates = computed(() => rateBars(this.a()));
  protected readonly fo = computed(() => (this.a().variants.some((v) => v.frequentist) ? forest(this.a()) : null));
  /** Control: the grey comparison colour. Tested variants: the accent first, then the palette, in the order the server lists them. */
  protected color(variant: string): string {
    const a = this.a();
    if (variant === a.control) return 'var(--series-prev)';
    return seriesColor(Math.max(0, a.variants.filter((v) => v.variant !== a.control).findIndex((v) => v.variant === variant)));
  }
  protected readonly clip = clipLabel;
  protected h(n: number): number { return n * ROW; }
  protected pct(x: number, digits = 2): string { return `${this.i18n.number(x * 100, digits)}${this.i18n.pctSign()}`; }
}
