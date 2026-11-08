import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Annotation, MATHS, TrendsResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { ListFilter } from 'lucide-angular';
import { Button, Icon, IconButton, SegmentedControl, Select, Table } from '../../ui';
import { analysis, bucketLabel, persisted } from '../analytics-shared/analysis';
import { AnalysisState, EventInput, FORM_CSS, PropFilters } from '../analytics-shared/parts';
import { SaveWidget } from '../analytics-shared/save-widget';
import { SeriesChart } from '../analytics-shared/series-chart';
import { HelpLink } from '../help/help-link';
import { DEFAULT_DRAFT, InsightDraft, LETTERS, NEEDS_PROPERTY, SeriesDraft, annotationIndex, buildQuery, emptySeries, toChartSeries } from './insights.logic';
import { ProjectGate } from '../observe/project-gate';

/** Trends / insights query builder: series, formula, aggregates, breakdown, interval, comparison; saved as a dashboard widget. */
@Component({
  selector: 'st-insights-page',
  imports: [ProjectGate, HelpLink, AnalysisState, EventInput, PropFilters, Button, Icon, IconButton, Select, SegmentedControl, SeriesChart, Table, SaveWidget, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('insights.title') }}</h1><st-help-link view="trends" />
        <div class="actions">
          <a st-button variant="ghost" routerLink="/dashboards" [queryParams]="filters.params()">{{ t('nav.dashboards') }}</a>
          @if (ws.canWrite()) { <button st-button variant="primary" type="button" [disabled]="!query()" (click)="saveOpen.set(true)">{{ t('dashboards.addWidget') }}</button> }
        </div>
      </div>

      <section class="card editor">
        <ol class="series">
          @for (s of draft().series; track $index; let i = $index) {
            <li>
              <div class="srow">
                <span class="n">{{ letters[i] }}</span>
                <st-event-input [label]="t('insights.event')" [hideLabel]="true" [placeholder]="t('funnels.eventPlaceholder')" [value]="s.event" (valueChange)="patchSeries(i, { event: $event })" />
                <st-select [options]="maths()" [value]="s.math" [label]="t('insights.math')" [hideLabel]="true" (valueChange)="patchSeries(i, { math: $any($event) })" />
                @if (needsProp(s)) { <input class="f prop" [value]="s.property" [attr.aria-label]="t('insights.property')" [placeholder]="t('insights.property')" (input)="patchSeries(i, { property: $any($event.target).value })" /> }
                <div class="actions">
                  <button st-button variant="secondary" size="sm" type="button" (click)="toggle(i)" [attr.aria-expanded]="open().has(i)"><st-icon [icon]="filterIcon" [size]="16" />{{ t('ana.filters') }}{{ s.properties.length ? ' (' + s.properties.length + ')' : '' }}</button>
                  <st-icon-button icon="remove" [label]="t('ana.remove')" [disabled]="draft().series.length <= 1" (pressed)="removeSeries(i)" />
                </div>
              </div>
              @if (open().has(i)) { <div class="sf"><st-prop-filters [value]="s.properties" (valueChange)="patchSeries(i, { properties: $event })" /></div> }
            </li>
          }
        </ol>
        <button st-button variant="secondary" size="sm" type="button" [disabled]="draft().series.length >= 5" (click)="addSeries()">{{ t('insights.addSeries') }}</button>

        <div class="row opts">
          <div class="field"><span>{{ t('insights.interval') }}</span><st-segmented [options]="intervals()" [value]="draft().interval" [label]="t('insights.interval')" (valueChange)="patch({ interval: $any($event) })" /></div>
          <label class="field grow"><span>{{ t('insights.breakdown') }}</span><input class="f" [value]="draft().breakdown" [placeholder]="t('funnels.breakdownHint')" (input)="patch({ breakdown: $any($event.target).value })" /></label>
          @if (draft().series.length > 1 && !draft().breakdown.trim()) {
            <label class="field grow"><span>{{ t('insights.formula') }}</span><input class="f" [value]="draft().formula" placeholder="B/A*100" (input)="patch({ formula: $any($event.target).value })" /></label>
          }
          <label class="chk"><input type="checkbox" [checked]="draft().compare" (change)="patch({ compare: $any($event.target).checked })" />{{ t('funnels.compare') }}</label>
          <div class="field"><span>{{ t('insights.chart') }}</span><st-segmented [options]="charts()" [value]="draft().chart" [label]="t('insights.chart')" (valueChange)="patch({ chart: $any($event) })" /></div>
        </div>
      </section>

      @if (!query()) {
        <p class="muted">{{ t('insights.needSeries') }}</p>
      } @else {
        <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="chartSeries().length === 0" (retry)="a.reload()">
          <section class="card">
            <st-series-chart [label]="t('insights.title')" [labels]="labels()" [series]="chartSeries()" [kind]="draft().chart" [loading]="a.loading()" [accent]="4" [annotations]="notes()" />
          </section>
          <st-table [columns]="cols()" [rows]="totals()" [caption]="t('ana.table')" csvName="insights" />
        </st-analysis-state>
      }
      <st-save-widget [(open)]="saveOpen" type="trends" [params]="query()" [defaultTitle]="defaultTitle()" />
    </div></st-project-gate>
  `,
  styles: [`:host { display: block; min-width: 0; } .page > * { min-width: 0; } 
    .editor { display: grid; gap: var(--sp-5); } .editor > button { justify-self: start; } .series { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-4); }
    .srow { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; } .srow st-select { width: 150px; }
    .n { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--primary-tint); color: var(--primary-text); font-size: var(--fs-13); font-weight: 600; flex: none; }
    .srow .prop { width: 160px; } .sf { padding: var(--sp-2) 0 var(--sp-2) 32px; }
    .opts { gap: var(--sp-4); } .grow { flex: 1 1 180px; }
    .page-head .actions { align-items: center; }
    ${FORM_CSS}
  `],
})
export class InsightsPage {
  protected readonly t = inject(I18n).t;
  protected readonly filterIcon = ListFilter;
  private readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly letters = LETTERS;
  protected readonly draft = persisted<InsightDraft>('q', DEFAULT_DRAFT, 'insights');
  protected readonly open = signal(new Set<number>());
  protected readonly saveOpen = signal(false);
  protected readonly annotations = signal<Annotation[]>([]);

  protected readonly maths = computed(() => MATHS.map((m) => ({ value: m, label: this.t('insights.math.' + m) })));
  protected readonly intervals = computed(() => (['hour', 'day', 'week'] as const).map((v) => ({ value: v, label: this.t('ana.period.' + v) })));
  protected readonly charts = computed(() => (['line', 'area', 'bar'] as const).map((v) => ({ value: v, label: this.t('insights.chart.' + v) })));
  protected readonly needsProp = (s: SeriesDraft) => NEEDS_PROPERTY.includes(s.math);

  protected readonly query = computed(() => buildQuery(this.draft(), toQueryFilters(this.filters.value())));
  private readonly req = computed(() => { const p = this.ws.project()?.id, q = this.query(); return p && q ? { p, q } : null; });
  protected readonly a = analysis(this.req, (r) => this.api.run<TrendsResult>(r.p, 'trends', r.q));
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => (this.res()?.buckets ?? []).map((b) => bucketLabel(b, this.res()!.interval, this.i18n.lang())));
  protected readonly chartSeries = computed(() => (this.res() ? toChartSeries(this.res()!, this.t('ana.previous')) : []));
  protected readonly notes = computed(() => {
    const b = this.res()?.buckets ?? [];
    return this.annotations().flatMap((n) => { const i = annotationIndex(b, n.ts); return i === null ? [] : [{ index: i, text: n.text }]; });
  });
  protected readonly cols = computed(() => [{ key: 'name', label: this.t('insights.series') }, { key: 'total', label: this.t('insights.total'), num: true }]);
  protected readonly totals = computed(() => this.chartSeries().map((s) => ({ name: s.name, total: this.i18n.number(Math.round(s.values.reduce((x, y) => x + y, 0) * 100) / 100) })));
  protected readonly defaultTitle = computed(() => this.draft().series.map((s) => s.event).filter(Boolean).join(' / '));

  constructor() {
    effect(() => {
      const p = this.ws.project()?.id, b = this.res()?.buckets;
      if (!p || !b?.length) return;
      void firstValueFrom(this.api.annotations(p, new Date(b[0]).toISOString())).then((n) => this.annotations.set(n)).catch(() => this.annotations.set([]));
    });
  }

  protected patch(p: Partial<InsightDraft>) { this.draft.update((d) => ({ ...d, ...p })); }
  protected patchSeries(i: number, p: Partial<SeriesDraft>) { this.draft.update((d) => ({ ...d, series: d.series.map((s, j) => (j === i ? { ...s, ...p } : s)) })); }
  protected addSeries() { this.draft.update((d) => ({ ...d, series: [...d.series, emptySeries()] })); }
  protected removeSeries(i: number) { this.draft.update((d) => ({ ...d, series: d.series.filter((_, j) => j !== i) })); }
  protected toggle(i: number) { this.open.update((o) => { const n = new Set(o); n.has(i) ? n.delete(i) : n.add(i); return n; }); }
}
