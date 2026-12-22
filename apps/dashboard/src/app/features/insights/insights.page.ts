import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Annotation, MATHS, TrendsResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { ListFilter } from 'lucide-angular';
import { Button, Icon, IconButton, SegmentedControl, Select, Table } from '../../ui';
import { bucketLabel, persisted, runAnalysis } from '../analytics-shared/analysis';
import { AnalysisState, EventInput, PropFilters } from '../analytics-shared/parts';
import { SaveWidget } from '../analytics-shared/save-widget';
import { SeriesChart } from '../analytics-shared/series-chart';
import { HelpLink } from '../help/help-link';
import { personalDataGuard } from '../analytics-shared/personal-data';
import { DEFAULT_DRAFT, InsightDraft, normalizeDraft, LETTERS, NEEDS_PROPERTY, seriesLabel, trendsError, widgetParams, SeriesDraft, annotationIndex, buildQuery, emptySeries, toChartSeries } from './insights.logic';
import { everReceived } from '../observe/ever-received';
import { NotInstalled } from '../observe/not-installed';
import { ProjectGate } from '../observe/project-gate';
import { patchAt, removeAt, toggleIn } from '../../core/list';

/** Trends / insights query builder: series, formula, aggregates, breakdown, interval, comparison; saved as a dashboard widget. */
@Component({
  selector: 'st-insights-page',
  imports: [NotInstalled, ProjectGate, HelpLink, AnalysisState, EventInput, PropFilters, Button, Icon, IconButton, Select, SegmentedControl, SeriesChart, Table, SaveWidget, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('insights.title') }}</h1><st-help-link view="trends" />
        <div class="actions">
          <a st-button variant="ghost" class="to-dash" routerLink="/dashboards" [queryParams]="filters.params()">{{ t('nav.dashboards') }}</a>
          @if (ws.can('edit_dashboards')) { <button st-button variant="primary" type="button" [disabled]="!query()" (click)="saveOpen.set(true)">{{ t('dashboards.addWidget') }}</button> }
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
                  @if (pd.allowed()) { <button st-button variant="secondary" size="sm" type="button" (click)="toggle(i)" [attr.aria-expanded]="open().has(i)"><st-icon [icon]="filterIcon" [size]="16" />{{ t('ana.filters') }}{{ s.properties.length ? ' (' + s.properties.length + ')' : '' }}</button> }
                  <st-icon-button icon="remove" [label]="t('ana.remove')" [disabled]="draft().series.length <= 1" (pressed)="removeSeries(i)" />
                </div>
              </div>
              @if (open().has(i) && pd.allowed()) { <div class="sf"><st-prop-filters [value]="s.properties" (valueChange)="patchSeries(i, { properties: $event })" /></div> }
            </li>
          }
        </ol>
        <button st-button variant="secondary" size="sm" type="button" [disabled]="draft().series.length >= 5" (click)="addSeries()">{{ t('insights.addSeries') }}</button>

        <div class="form-row opts">
          <div class="field"><span>{{ t('insights.interval') }}</span><st-segmented [options]="intervals()" [value]="draft().interval" [label]="t('insights.interval')" (valueChange)="patch({ interval: $any($event) })" /></div>
          @if (pd.allowed()) { <st-event-input class="grow" source="props" [label]="t('insights.breakdown')" [placeholder]="t('funnels.breakdownHint')" [value]="draft().breakdown" (valueChange)="patch({ breakdown: $event })" /> }
          @if (draft().series.length > 1 && !draft().breakdown.trim()) {
            <label class="field grow"><span>{{ t('insights.formula') }}</span><input class="f" [value]="draft().formula" placeholder="B/A*100" (input)="patch({ formula: $any($event.target).value })" /></label>
          }
          <label class="chk"><input type="checkbox" [checked]="draft().compare" (change)="patch({ compare: $any($event.target).checked })" />{{ t('funnels.compare') }}</label>
          <div class="field"><span>{{ t('insights.chart') }}</span><st-segmented [options]="charts()" [value]="draft().chart" [label]="t('insights.chart')" (valueChange)="patch({ chart: $any($event) })" /></div>
        </div>
        @if (pdNotice(); as n) { <p class="muted small" role="status" data-test="personal-data-notice">{{ n }}</p> }
      </section>

      @if (received() === false) {
        <st-not-installed />
      } @else if (!query()) {
        <p class="muted">{{ t('insights.needSeries') }}</p>
      } @else {
        <st-analysis-state [loading]="a.loading()" [error]="error()" [hasData]="!!res()" [empty]="chartSeries().length === 0" (retry)="a.reload()">
          <section class="card">
            <st-series-chart [label]="t('insights.title')" [labels]="labels()" [series]="chartSeries()" [kind]="draft().chart" [loading]="a.loading()" [annotations]="notes()" />
          </section>
          <st-table [columns]="cols()" [rows]="totals()" [caption]="t('ana.table')" csvName="insights" />
        </st-analysis-state>
      }
      <st-save-widget [(open)]="saveOpen" type="trends" [params]="toSave()" [defaultTitle]="defaultTitle()" />
    </div></st-project-gate>
  `,
  styles: [`
    .editor { display: grid; gap: var(--sp-5); } .editor > button { justify-self: start; } .series { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-4); }
    .srow { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; } .srow st-select { width: 150px; }
    .n { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--primary-tint); color: var(--primary-text); font-size: var(--fs-13); font-weight: 600; flex: none; }
    .srow .prop { width: 160px; } .sf { padding: var(--sp-2) 0 var(--sp-2) 32px; }
    .opts { gap: var(--sp-4); } .grow { flex: 1 1 180px; }
    .page-head .actions { align-items: center; }
    /* Phones: the ghost "Dashboards" link would wrap alone above the primary button; Dashboards is in the navigation already. */
    @media (max-width: 720px) { .to-dash { display: none; } }
    /* When the options do not fit one line, the compare checkbox takes its own last line: line 1 keeps interval, breakdown and chart aligned. */
    .editor { container-type: inline-size; }
    @container (max-width: 860px) { .opts .chk { flex-basis: 100%; order: 10; } }
   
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
  protected readonly draft = persisted<InsightDraft>('q', DEFAULT_DRAFT, 'insights', normalizeDraft);
  protected readonly open = signal(new Set<number>());
  protected readonly saveOpen = signal(false);
  protected readonly annotations = signal<Annotation[]>([]);

  protected readonly maths = computed(() => MATHS.map((m) => ({ value: m, label: this.t('insights.math.' + m) })));
  protected readonly intervals = computed(() => (['hour', 'day', 'week'] as const).map((v) => ({ value: v, label: this.t('ana.period.' + v) })));
  protected readonly charts = computed(() => (['line', 'area', 'bar'] as const).map((v) => ({ value: v, label: this.t('insights.chart.' + v) })));
  protected readonly needsProp = (s: SeriesDraft) => NEEDS_PROPERTY.includes(s.math);

  /** Breakdown and property filters need view_personal_data (custom roles): hidden and left out of the query without it. */
  protected readonly pd = personalDataGuard(this.ws, this.t);
  protected readonly query = computed(() => this.pd.apply(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly toSave = computed(() => widgetParams(this.query(), this.draft().chart));
  protected readonly pdNotice = computed(() => this.pd.notice(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly a = runAnalysis<TrendsResult>('trends', (f) => this.pd.apply(buildQuery(this.draft(), f)));
  protected readonly error = computed(() => trendsError(this.t, this.a.error()));
  protected readonly res = this.a.data;
  /** Asked only when the chart has nothing to show (a trend without data is a flat line at 0). */
  protected readonly received = everReceived(() => !this.query() || (!!this.res() && this.chartSeries().every((s) => s.values.every((v) => !v))));
  protected readonly labels = computed(() => (this.res()?.buckets ?? []).map((b) => bucketLabel(b, this.res()!.interval, this.i18n.lang())));
  protected readonly chartSeries = computed(() => (this.res() ? toChartSeries(this.res()!, this.t('ana.previous'), { t: this.t, series: this.query()?.series }) : []));
  protected readonly notes = computed(() => {
    const b = this.res()?.buckets ?? [];
    return this.annotations().flatMap((n) => { const i = annotationIndex(b, n.ts, this.ws.project()?.timezone, this.res()?.interval); return i === null ? [] : [{ index: i, text: n.text }]; });
  });
  protected readonly cols = computed(() => [{ key: 'name', label: this.t('insights.series') }, { key: 'total', label: this.t('insights.total'), num: true }]);
  // The server's total of the period (unique visitors over 7 days is not the sum of 7 daily counts; averages and formulas neither); the sum only when it is missing.
  protected readonly totals = computed(() => this.chartSeries().map((s) => {
    const sum = Math.round(s.values.reduce<number>((x, y) => x + (y ?? 0), 0) * 100) / 100;
    const total = s.total === undefined ? sum : s.total;
    return { name: s.name, total: total === null ? '-' : this.i18n.number(Math.round(total * 100) / 100) };
  }));
  protected readonly defaultTitle = computed(() => this.draft().series.filter((s) => s.event.trim()).map((s) => seriesLabel(this.t, { ...s, event: s.event.trim(), property: this.needsProp(s) ? s.property.trim() : undefined })).join(' / '));

  constructor() {
    effect(() => {
      const p = this.ws.project()?.id, b = this.res()?.buckets;
      if (!p || !b?.length) return;
      // Buckets are wall times of the project's zone: start a day earlier than their face value read as UTC to cover every offset.
      void firstValueFrom(this.api.annotations(p, new Date(Date.parse(b[0] + (b[0].length === 10 ? 'T00:00:00Z' : 'Z')) - 86_400_000).toISOString())).then((n) => this.annotations.set(n)).catch(() => this.annotations.set([]));
    });
  }

  protected patch(p: Partial<InsightDraft>) { this.draft.update((d) => ({ ...d, ...p })); }
  protected patchSeries(i: number, p: Partial<SeriesDraft>) { this.draft.update((d) => ({ ...d, series: patchAt(d.series, i, p) })); }
  protected addSeries() { this.draft.update((d) => ({ ...d, series: [...d.series, emptySeries()] })); }
  protected removeSeries(i: number) { this.draft.update((d) => ({ ...d, series: removeAt(d.series, i) })); }
  protected toggle(i: number) { this.open.update((o) => toggleIn(o, i)); }
}
