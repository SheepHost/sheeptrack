import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ExperimentAnalysis } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { seriesColor } from '../analytics-shared/series-chart';
import { clipLabel, forest, rateBars } from './exp.model';

const W = 360, LABEL = 88, RIGHT = 56, ROW = 34;
const BAR_X = LABEL, BAR_W = W - LABEL - RIGHT;

/** Hand-rolled SVG charts: conversion rate, 95 % interval of the difference (forest plot), Bayesian P(best). */
@Component({
  selector: 'st-exp-charts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <figure>
      <figcaption>{{ t('exp.chart.rate') }}</figcaption>
      <svg [attr.viewBox]="'0 0 ' + W + ' ' + h(rates().length)" role="img" [attr.aria-label]="t('exp.chart.rate')">
        @for (r of rates(); track r.variant; let i = $index) {
          <text class="lbl" [attr.x]="0" [attr.y]="i * ROW + 20">{{ clip(r.variant) }}<title>{{ r.variant }}</title></text>
          <rect class="bar" [attr.x]="BAR_X" [attr.y]="i * ROW + 8" [attr.width]="BAR_W" height="16" rx="4" [style.transform]="'scaleX(' + r.w + ')'" [style.fill]="color(i)" />
          <text class="val num" [attr.x]="W" [attr.y]="i * ROW + 20" text-anchor="end">{{ pct(r.rate) }}</text>
        }
      </svg>
    </figure>

    @if (fo(); as f) {
      <figure>
        <figcaption>{{ t('exp.chart.ci', { c: control() }) }}</figcaption>
        <svg [attr.viewBox]="'0 0 ' + W + ' ' + (h(f.rows.length) + 16)" role="img" [attr.aria-label]="t('exp.chart.ci', { c: control() })">
          <line class="zero" [attr.x1]="BAR_X + f.zero * BAR_W" [attr.x2]="BAR_X + f.zero * BAR_W" y1="0" [attr.y2]="h(f.rows.length)" />
          @for (r of f.rows; track r.variant; let i = $index) {
            <text class="lbl" x="0" [attr.y]="i * ROW + 21">{{ clip(r.variant) }}<title>{{ r.variant }}</title></text>
            <line class="ci" [class.sig]="r.significant" [attr.x1]="BAR_X + r.lo * BAR_W" [attr.x2]="BAR_X + r.hi * BAR_W" [attr.y1]="i * ROW + 17" [attr.y2]="i * ROW + 17" />
            <circle [attr.cx]="BAR_X + r.mid * BAR_W" [attr.cy]="i * ROW + 17" r="5" [style.fill]="r.significant ? 'var(--success)' : 'var(--text-2)'" />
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
          <rect class="bar" [attr.x]="BAR_X" [attr.y]="i * ROW + 8" [attr.width]="BAR_W" height="16" rx="4" [style.transform]="'scaleX(' + v.bayesian.probBest + ')'" [style.fill]="color(i)" />
          <text class="val num" [attr.x]="W" [attr.y]="i * ROW + 20" text-anchor="end">{{ pct(v.bayesian.probBest, 0) }}</text>
        }
      </svg>
    </figure>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-5); grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); }
    figure { margin: 0; display: grid; gap: var(--sp-2); }
    figcaption { font-weight: 600; font-size: var(--fs-13); }
    svg { width: 100%; height: auto; overflow: visible; }
    text { fill: var(--text); font: 500 12px var(--font-ui); } .val, .axis { fill: var(--text-2); font-variant-numeric: tabular-nums; } .axis { font-size: 10px; }
    .bar { transform-box: fill-box; transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
    .track { fill: var(--surface-2); }
    .zero { stroke: var(--border-strong); stroke-dasharray: 3 3; }
    .ci { stroke: var(--text-2); stroke-width: 3; stroke-linecap: round; } .ci.sig { stroke: var(--success); }
  `,
})
export class ExpCharts {
  readonly a = input.required<ExperimentAnalysis>();
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly W = W; protected readonly ROW = ROW; protected readonly BAR_X = BAR_X; protected readonly BAR_W = BAR_W;
  protected readonly control = computed(() => this.a().control);
  protected readonly rates = computed(() => rateBars(this.a()));
  protected readonly fo = computed(() => (this.a().variants.some((v) => v.frequentist) ? forest(this.a()) : null));
  protected readonly color = seriesColor;
  protected readonly clip = clipLabel;
  protected h(n: number): number { return n * ROW; }
  protected pct(x: number, digits = 2): string { return `${this.i18n.number(x * 100, digits)} %`; }
}
