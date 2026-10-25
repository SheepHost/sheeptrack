import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { AnalyticsApi, LifecycleResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { SegmentedControl } from '../../ui';
import { analysis, bucketLabel, persisted } from '../analytics-shared/analysis';
import { AnalysisState, EventInput, FORM_CSS } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';

/** Lifecycle: new / returning / resurrecting / dormant users per period (FR-ADV lifecycle). */
@Component({
  selector: 'st-lifecycle-view',
  imports: [AnalysisState, SeriesChart, SegmentedControl, EventInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor row">
      <div class="field"><span>{{ t('insights.interval') }}</span><st-segmented [options]="intervals()" [value]="draft().interval" [label]="t('insights.interval')" (valueChange)="patch({ interval: $any($event) })" /></div>
      <st-event-input [label]="t('paths.activity')" [placeholder]="t('paths.anyEvent')" [value]="draft().event" (valueChange)="patch({ event: $event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.buckets?.length ?? 0) === 0" (retry)="a.reload()">
      <section class="card">
        <st-series-chart [label]="t('paths.tab.lifecycle')" [labels]="labels()" [series]="series()" kind="bar" [loading]="a.loading()" [accent]="3" />
        <p class="small muted">{{ t('paths.lifecycleHint') }}</p>
      </section>
    </st-analysis-state>
  `,
  styles: [`.editor { gap: var(--sp-3); } ${FORM_CSS}`],
})
export class LifecycleView {
  protected readonly t = inject(I18n).t;
  private readonly i18n = inject(I18n);
  private readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly draft = persisted<{ interval: 'day' | 'week'; event: string }>('lq', { interval: 'day', event: '' });
  protected readonly intervals = computed(() => (['day', 'week'] as const).map((v) => ({ value: v, label: this.t('ana.period.' + v) })));
  private readonly req = computed(() => {
    const p = this.ws.project()?.id, d = this.draft();
    return p ? { p, q: { interval: d.interval, ...(d.event.trim() ? { event: d.event.trim() } : {}), filters: toQueryFilters(this.filters.value()) } } : null;
  });
  protected readonly a = analysis(this.req, (r) => this.api.run<LifecycleResult>(r.p, 'lifecycle', r.q));
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => (this.res()?.buckets ?? []).map((b) => bucketLabel(b, this.draft().interval, this.i18n.lang())));
  protected readonly series = computed(() => {
    const r = this.res();
    return r ? (['new', 'returning', 'resurrecting', 'dormant'] as const).map((k) => ({ name: this.t('paths.lc.' + k), values: r[k] })) : [];
  });
  protected patch(p: Partial<{ interval: 'day' | 'week'; event: string }>) { this.draft.update((d) => ({ ...d, ...p })); }
}
