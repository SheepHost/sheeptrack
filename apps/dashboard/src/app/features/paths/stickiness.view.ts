import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { AnalyticsApi, StickinessResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { SegmentedControl } from '../../ui';
import { analysis, pct, persisted } from '../analytics-shared/analysis';
import { AnalysisState, EventInput, FORM_CSS } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';

/** Stickiness: how many users were active on 1, 2, 3... periods of the range (FR-ADV stickiness). */
@Component({
  selector: 'st-stickiness-view',
  imports: [AnalysisState, SeriesChart, SegmentedControl, EventInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor row">
      <div class="field"><span>{{ t('insights.interval') }}</span><st-segmented [options]="intervals()" [value]="draft().interval" [label]="t('insights.interval')" (valueChange)="patch({ interval: $any($event) })" /></div>
      <st-event-input [label]="t('paths.activity')" [placeholder]="t('paths.anyEvent')" [value]="draft().event" (valueChange)="patch({ event: $event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.totalUsers ?? 0) === 0" (retry)="a.reload()">
      <section class="card">
        <st-series-chart [label]="t('paths.tab.stickiness')" [labels]="labels()" [series]="series()" kind="bar" [loading]="a.loading()" [accent]="3" />
        <p class="small muted">{{ t('paths.stickyHint', { n: i18n.number(res()?.totalUsers ?? 0), p: res()?.periodLength ?? 0 }) }} {{ t('paths.stickyTop', { s: pct(res()?.buckets?.[0]?.share ?? 0) }) }}</p>
      </section>
    </st-analysis-state>
  `,
  styles: [`.editor { gap: var(--sp-3); } ${FORM_CSS}`],
})
export class StickinessView {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  private readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly pct = pct;
  protected readonly draft = persisted<{ interval: 'day' | 'week'; event: string }>('sq', { interval: 'day', event: '' });
  protected readonly intervals = computed(() => (['day', 'week'] as const).map((v) => ({ value: v, label: this.t('ana.period.' + v) })));
  private readonly req = computed(() => {
    const p = this.ws.project()?.id, d = this.draft();
    return p ? { p, q: { interval: d.interval, ...(d.event.trim() ? { event: d.event.trim() } : {}), filters: toQueryFilters(this.filters.value()) } } : null;
  });
  protected readonly a = analysis(this.req, (r) => this.api.run<StickinessResult>(r.p, 'stickiness', r.q));
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => (this.res()?.buckets ?? []).map((b) => '' + b.active));
  protected readonly series = computed(() => (this.res() ? [{ name: this.t('ana.users'), values: this.res()!.buckets.map((b) => b.users) }] : []));
  protected patch(p: Partial<{ interval: 'day' | 'week'; event: string }>) { this.draft.update((d) => ({ ...d, ...p })); }
}
