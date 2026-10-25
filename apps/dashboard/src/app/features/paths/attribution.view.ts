import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { AnalyticsApi, AttributionResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Select, Table } from '../../ui';
import { analysis, persisted } from '../analytics-shared/analysis';
import { AnalysisState, EventInput, FORM_CSS } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';

type Dim = 'source' | 'medium' | 'campaign' | 'source_medium_campaign';
interface Draft { conversionEvent: string; dimension: Dim; lookbackDays: number }

/** Attribution: conversions credited to the first or the last touch per acquisition dimension (FR-ADV attribution). */
@Component({
  selector: 'st-attribution-view',
  imports: [AnalysisState, SeriesChart, EventInput, Select, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor row">
      <st-event-input [label]="t('paths.conversion')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().conversionEvent" (valueChange)="patch({ conversionEvent: $event })" />
      <st-select [options]="dims()" [value]="draft().dimension" [label]="t('paths.dimension')" (valueChange)="patch({ dimension: $any($event) })" />
      <st-select [options]="lookbacks()" [value]="'' + draft().lookbackDays" [label]="t('paths.lookback')" (valueChange)="patch({ lookbackDays: +$event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.rows?.length ?? 0) === 0" (retry)="a.reload()">
      <section class="card">
        <st-series-chart [label]="t('paths.tab.attribution')" [labels]="labels()" [series]="series()" kind="bar" [loading]="a.loading()" [accent]="3" />
      </section>
      <st-table [columns]="cols()" [rows]="rows()" [caption]="t('paths.tab.attribution')" csvName="attribution" />
    </st-analysis-state>
  `,
  styles: [`.editor { gap: var(--sp-3); } ${FORM_CSS}`],
})
export class AttributionView {
  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  private readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly lookbacks = computed(() => [7, 14, 30, 90].map((n) => ({ value: '' + n, label: this.t('paths.days', { n }) })));
  protected readonly draft = persisted<Draft>('aq', { conversionEvent: 'purchase', dimension: 'source', lookbackDays: 30 });
  protected readonly dims = computed(() => (['source', 'medium', 'campaign', 'source_medium_campaign'] as Dim[]).map((v) => ({ value: v, label: this.t('paths.dim.' + v) })));
  private readonly req = computed(() => { const p = this.ws.project()?.id, d = this.draft(); return p && d.conversionEvent.trim() ? { p, q: { ...d, conversionEvent: d.conversionEvent.trim(), filters: toQueryFilters(this.filters.value()) } } : null; });
  protected readonly a = analysis(this.req, (r) => this.api.run<AttributionResult>(r.p, 'attribution', r.q));
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => (this.res()?.rows ?? []).map((r) => r.label));
  protected readonly series = computed(() => (this.res() ? [{ name: this.t('paths.firstTouch'), values: this.res()!.rows.map((r) => r.firstTouch) }, { name: this.t('paths.lastTouch'), values: this.res()!.rows.map((r) => r.lastTouch) }] : []));
  protected readonly cols = computed(() => [{ key: 'label', label: this.t('paths.dimension') }, { key: 'first', label: this.t('paths.firstTouch'), num: true }, { key: 'last', label: this.t('paths.lastTouch'), num: true }]);
  protected readonly rows = computed(() => (this.res()?.rows ?? []).map((r) => ({ label: r.label, first: this.i18n.number(r.firstTouch), last: this.i18n.number(r.lastTouch) })));
  protected patch(p: Partial<Draft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
