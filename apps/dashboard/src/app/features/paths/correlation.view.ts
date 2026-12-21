import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CorrelationResult } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Badge, Table } from '../../ui';
import { persisted, runAnalysis } from '../analytics-shared/analysis';
import { AnalysisState, EventInput } from '../analytics-shared/parts';

/** Correlation: which properties distinguish users who reach the success event from those who do not (FR-ADV correlation). */
@Component({
  selector: 'st-correlation-view',
  imports: [AnalysisState, EventInput, Table, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor form-row">
      <st-event-input [label]="t('paths.corrStart')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().start" (valueChange)="patch({ start: $event })" />
      <st-event-input [label]="t('paths.corrSuccess')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().success" (valueChange)="patch({ success: $event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.items?.length ?? 0) === 0" (retry)="a.reload()">
      <p class="small muted">{{ t('paths.corrSummary', { s: i18n.number(res()?.successUsers ?? 0), f: i18n.number(res()?.failureUsers ?? 0) }) }}</p>
      @if (res()?.propertiesWithheld) { <p class="small muted" role="status" data-test="personal-data-notice">{{ t('paths.corrWithheld') }}</p> }
      <st-table [columns]="cols()" [rows]="rows()" [caption]="t('paths.tab.correlation')" csvName="correlation">
        <ng-template #stCell let-row let-col="col">
          @if (col.key === 'correlation') { <st-badge [tone]="row.correlation === 'success' ? 'success' : 'danger'">{{ t('paths.corr.' + row.correlation) }}</st-badge> } @else { {{ row[col.key] }} }
        </ng-template>
      </st-table>
    </st-analysis-state>
  `,
  styles: `:host { display: grid; gap: var(--sp-5); }`,
})
export class CorrelationView {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly draft = persisted<{ start: string; success: string }>('cq', { start: '$pageview', success: 'purchase' });
  protected readonly a = runAnalysis<CorrelationResult>('correlation', (filters) => {
    const d = this.draft();
    return d.start.trim() && d.success.trim() ? { steps: [{ event: d.start.trim() }, { event: d.success.trim() }], limit: 30, filters } : null;
  });
  protected readonly res = this.a.data;
  protected readonly cols = computed(() => [
    { key: 'prop', label: this.t('paths.property'), wrap: 'anywhere' as const }, { key: 'odds', label: this.t('paths.odds'), num: true },
    { key: 'ok', label: this.t('paths.withSuccess'), num: true }, { key: 'ko', label: this.t('paths.withFailure'), num: true }, { key: 'correlation', label: this.t('paths.corrKind') },
  ]);
  protected readonly rows = computed(() => (this.res()?.items ?? []).map((i) => ({
    prop: i.kind === 'property' ? `${i.key} = ${i.value}` : i.key, // event items have no value
    odds: i.oddsRatio == null ? '-' : this.i18n.number(i.oddsRatio, 2),
    ok: this.i18n.number(i.successWith), ko: this.i18n.number(i.failureWith), correlation: i.correlation,
  })));
  protected patch(p: Partial<{ start: string; success: string }>) { this.draft.update((d) => ({ ...d, ...p })); }
}
