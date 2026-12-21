import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { SeriesDef, AttributionResult, CorrelationResult, FunnelResult, LifecycleResult, PathsResult, RetentionResult, StickinessResult, TrendsResult, WidgetType } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { bucketLabel } from '../analytics-shared/analysis';
import { ChartAnnotation, SeriesChart } from '../analytics-shared/series-chart';
import { annotationIndex, toChartSeries } from '../insights/insights.logic';
import { average } from '../retention/retention.logic';
import { barRows } from '../funnels/funnels.logic';

/** Renders the saved result of one dashboard widget (compact form of each analysis). */
@Component({
  selector: 'st-widget-view',
  imports: [SeriesChart],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (type()) {
      @case ('funnel') {
        <ul class="bars">
          @for (r of funnel(); track r.index) {
            <li><span class="l">{{ r.index }}. {{ r.event }}</span><span class="t"><span class="fill" [style.width.%]="r.width * 100"></span></span><span class="v num">{{ i18n.number(r.count) }} <span class="muted">{{ pct(r.fromFirst, 0) }}</span></span></li>
          }
        </ul>
      }
      @case ('paths') {
        <ul class="list">@for (l of topFlows(); track $index) { <li><span>{{ l.s }} → {{ l.t }}</span><span class="num muted">{{ i18n.number(l.v) }}</span></li> }</ul>
      }
      @case ('correlation') {
        <ul class="list">@for (c of corr(); track $index) { <li><span>{{ c.kind === 'property' ? c.key + ' = ' + c.value : c.key }}</span><span class="muted">{{ t('paths.corr.' + c.correlation) }}</span></li> }</ul>
      }
      @default {
        <st-series-chart [label]="title()" [labels]="labels()" [series]="series()" [kind]="kind()"[annotations]="notes()" [height]="180" [formatter]="fmt()" />
      }
    }
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .bars, .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); font-size: var(--fs-13); }
    .bars li { display: grid; grid-template-columns: minmax(60px, 120px) 1fr auto; gap: var(--sp-2); align-items: center; }
    .l { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .t { height: 14px; position: relative; } .fill { position: absolute; inset: 0 auto 0 0; background: var(--accent, var(--primary)); border-radius: 0 4px 4px 0; }
    .list li { display: flex; justify-content: space-between; gap: var(--sp-3); border-bottom: 1px solid var(--border); padding-bottom: var(--sp-1); } .num { font-variant-numeric: tabular-nums; }
  `,
})
export class WidgetView {
  readonly type = input.required<WidgetType>();
  readonly result = input.required<unknown>();
  /** The query of the widget: names its series in the language of the page. */
  readonly params = input<unknown>(null);
  readonly title = input('');
  readonly annotations = input<{ ts: string; text: string }[]>([]);
  protected readonly i18n = inject(I18n);
  protected readonly t = inject(I18n).t;
  protected readonly pct = inject(I18n).pct;
  private readonly ws = inject(Workspace);

  /** A trends result that is not one (an answer from another version) draws an empty chart instead of breaking the whole dashboard. */
  private readonly trends = computed(() => { const r = this.type() === 'trends' ? (this.result() as TrendsResult | null) : null; return r && Array.isArray(r.buckets) && Array.isArray(r.series) ? r : null; });
  protected readonly funnel = computed(() => { const g = this.type() === 'funnel' ? (this.result() as FunnelResult | null)?.groups?.[0] : null; return g ? barRows(g) : []; });
  protected readonly topFlows = computed(() => {
    const r = this.type() === 'paths' ? (this.result() as PathsResult) : null;
    return (r?.links ?? []).slice().sort((a, b) => b.value - a.value).slice(0, 6).map((l) => ({ s: l.source.split(':').slice(1).join(':'), t: l.target.split(':').slice(1).join(':'), v: l.value }));
  });
  protected readonly corr = computed(() => (this.type() === 'correlation' ? (this.result() as CorrelationResult).items.slice(0, 6) : []));
  protected readonly kind = computed(() => (['lifecycle', 'stickiness', 'attribution'].includes(this.type()) ? 'bar' : this.type() === 'web' ? 'area' : 'line') as 'line' | 'area' | 'bar');
  protected readonly fmt = computed(() => (this.type() === 'retention' ? (v: number) => `${Math.round(v)}%` : null));

  protected readonly labels = computed(() => {
    const r = this.result(), lang = this.i18n.lang();
    switch (this.type()) {
      case 'trends': { const t = this.trends(); return t ? t.buckets.map((b) => bucketLabel(b, t.interval, lang)) : []; }
      case 'retention': return Array.from({ length: (r as RetentionResult).periods + 1 }, (_, k) => `${(r as RetentionResult).period === 'week' ? 'W' : 'D'}${k}`);
      case 'lifecycle': return (r as LifecycleResult).buckets.map((b) => bucketLabel(b, 'day', lang));
      case 'stickiness': return (r as StickinessResult).buckets.map((b) => '' + b.active);
      case 'attribution': return (r as AttributionResult).rows.map((x) => x.label);
      case 'web': return (r as { series: { bucket: string }[] }).series.map((s) => bucketLabel(s.bucket, 'day', lang));
      default: return [];
    }
  });
  protected readonly series = computed(() => {
    const r = this.result();
    switch (this.type()) {
      case 'trends': { const t = this.trends(); return t ? toChartSeries(t, this.t('ana.previous'), { t: this.t, series: (this.params() as { series?: SeriesDef[] } | null)?.series }) : []; }
      case 'retention': { const x = r as RetentionResult; return [{ name: this.t('retention.average'), values: average(x.cohorts, x.periods + 1).map((v) => (v ?? 0) * 100) }]; }
      case 'lifecycle': return (['new', 'returning', 'resurrecting', 'dormant'] as const).map((k) => ({ name: this.t('paths.lc.' + k), values: (r as LifecycleResult)[k] }));
      case 'stickiness': return [{ name: this.t('ana.users'), values: (r as StickinessResult).buckets.map((b) => b.users) }];
      case 'attribution': return [{ name: this.t('paths.firstTouch'), values: (r as AttributionResult).rows.map((x) => x.firstTouch) }, { name: this.t('paths.lastTouch'), values: (r as AttributionResult).rows.map((x) => x.lastTouch) }];
      case 'web': return [{ name: this.t('dashboards.pageviews'), values: (r as { series: { pageviews: number }[] }).series.map((s) => s.pageviews) }];
      default: return [];
    }
  });
  protected readonly notes = computed<ChartAnnotation[]>(() => {
    const t = this.trends();
    return t ? this.annotations().flatMap((n) => { const i = annotationIndex(t.buckets, n.ts, this.ws.project()?.timezone, t.interval); return i === null ? [] : [{ index: i, text: n.text }]; }) : [];
  });
}
