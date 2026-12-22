import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { AttributionResult, Money } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Select, SourceIcon, Table } from '../../ui';
import { oneOf, persisted, runAnalysis } from '../analytics-shared/analysis';
import { AnalysisState, EventInput } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';
import { MoneyList } from '../revenue/money';
import { RevenueInvite } from '../revenue/revenue-invite';
import { moneyText } from '../revenue/revenue.logic';

const DIMS = ['source', 'medium', 'campaign', 'source_medium_campaign'] as const;
type Dim = (typeof DIMS)[number];
interface Draft { conversionEvent: string; dimension: Dim; lookbackDays: number }

/** Attribution: conversions credited to the first or the last touch per acquisition dimension (FR-ADV attribution). */
@Component({
  selector: 'st-attribution-view',
  imports: [AnalysisState, SeriesChart, EventInput, MoneyList, RevenueInvite, Select, SourceIcon, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor form-row">
      <st-event-input [label]="t('paths.conversion')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().conversionEvent" (valueChange)="patch({ conversionEvent: $event })" />
      <st-select [options]="dims()" [value]="draft().dimension" [label]="t('paths.dimension')" (valueChange)="patch({ dimension: $any($event) })" />
      <st-select [options]="lookbacks()" [value]="'' + draft().lookbackDays" [label]="t('paths.lookback')" (valueChange)="patch({ lookbackDays: +$event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.rows?.length ?? 0) === 0" (retry)="a.reload()">
      <section class="card">
        <st-series-chart [label]="t('paths.tab.attribution')" [labels]="labels()" [series]="series()" kind="bar" [loading]="a.loading()" />
      </section>
      <st-table [columns]="cols()" [rows]="rows()" [stack]="withMoney()" [caption]="t('paths.tab.attribution')" csvName="attribution">
        <ng-template #stCell let-row let-col="col">
          @if (col.key === 'label' && (draft().dimension === 'source' || draft().dimension === 'campaign')) { <st-source-icon [label]="row.label" [campaign]="draft().dimension === 'campaign'" /> }
          @else if (col.money) { <st-money [amounts]="row[col.key]" /> } @else { {{ row[col.key] }} }
        </ng-template>
      </st-table>
      @if (withMoney()) { <p class="small muted">{{ t('paths.revenueRule') }}</p> } @else { <st-revenue-invite /> }
    </st-analysis-state>
  `,
  styles: `:host { display: grid; gap: var(--sp-5); }`,
})
export class AttributionView {
  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  protected readonly lookbacks = computed(() => [7, 14, 30, 90].map((n) => ({ value: '' + n, label: this.t('paths.days', { n }) })));
  protected readonly draft = persisted<Draft>('aq', { conversionEvent: 'purchase', dimension: 'source', lookbackDays: 30 }, undefined, (d) => ({ ...d, dimension: oneOf(d.dimension, DIMS, 'source') }));
  protected readonly dims = computed(() => DIMS.map((v) => ({ value: v, label: this.t('paths.dim.' + v) })));
  protected readonly a = runAnalysis<AttributionResult>('attribution', (filters) => { const d = this.draft(); return d.conversionEvent.trim() ? { ...d, conversionEvent: d.conversionEvent.trim(), filters } : null; });
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => (this.res()?.rows ?? []).map((r) => r.label));
  protected readonly series = computed(() => (this.res() ? [{ name: this.t('paths.firstTouch'), values: this.res()!.rows.map((r) => r.firstTouch) }, { name: this.t('paths.lastTouch'), values: this.res()!.rows.map((r) => r.lastTouch) }] : []));
  protected readonly cols = computed(() => [{ key: 'label', label: this.t('paths.dimension'), wrap: 'anywhere' as const }, { key: 'first', label: this.t('paths.firstTouch'), num: true }, { key: 'last', label: this.t('paths.lastTouch'), num: true },
    ...(this.withMoney() ? [this.count('buyersFirst'), this.moneyCol('moneyFirst'), this.count('buyersLast'), this.moneyCol('moneyLast')] : [])]);
  protected readonly withMoney = computed(() => !!this.res()?.rows.some((r) => r.revenue));
  private count(key: string) { return { key, label: this.t('paths.' + key), num: true }; }
  private moneyCol(key: string) { return { key, label: this.t('paths.' + key), num: true, money: true, value: (r: Record<string, Money[]>) => moneyText(r[key], this.i18n.money) }; }
  protected readonly rows = computed(() => (this.res()?.rows ?? []).map((r) => ({ label: r.label, first: this.i18n.number(r.firstTouch), last: this.i18n.number(r.lastTouch),
    buyersFirst: this.i18n.number(r.revenue?.first.buyers ?? 0), moneyFirst: r.revenue?.first.amounts ?? [], buyersLast: this.i18n.number(r.revenue?.last.buyers ?? 0), moneyLast: r.revenue?.last.amounts ?? [] })));
  protected patch(p: Partial<Draft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
