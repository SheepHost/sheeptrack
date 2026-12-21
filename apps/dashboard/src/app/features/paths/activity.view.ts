import { ChangeDetectionStrategy, Component, HostAttributeToken, computed, inject } from '@angular/core';
import { LifecycleResult, StickinessResult } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { SegmentedControl } from '../../ui';
import { bucketLabel, oneOf, persisted, runAnalysis } from '../analytics-shared/analysis';
import { AnalysisState, EventInput } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';

const KINDS = ['new', 'returning', 'resurrecting', 'dormant'] as const;
type Draft = { interval: 'day' | 'week'; event: string };

/**
 * `kind="lifecycle"`: new / returning / resurrecting / dormant users per period. `kind="stickiness"`: how many users
 * were active on 1, 2, 3... periods of the range (FR-ADV). Same editor, one URL key each (lq / sq).
 */
@Component({
  selector: 'st-activity-view',
  imports: [AnalysisState, SeriesChart, SegmentedControl, EventInput],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card editor form-row">
      <div class="field"><span>{{ t('insights.interval') }}</span><st-segmented [options]="intervals()" [value]="draft().interval" [label]="t('insights.interval')" (valueChange)="patch({ interval: $any($event) })" /></div>
      <st-event-input [label]="t('paths.activity')" [placeholder]="t('paths.anyEvent')" [value]="draft().event" (valueChange)="patch({ event: $event })" />
    </section>
    <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="empty()" (retry)="a.reload()">
      <section class="card">
        <st-series-chart [label]="t('paths.tab.' + kind)" [labels]="labels()" [series]="series()" kind="bar" [loading]="a.loading()" />
        @if (sticky(); as s) {
          <p class="small muted">{{ t('paths.stickyHint', { n: i18n.number(s.totalUsers), p: s.periodLength }) }} {{ t('paths.stickyTop', { s: pct(s.buckets[0]?.share ?? 0) }) }}</p>
        } @else {
          <p class="small muted">{{ t('paths.lifecycleHint') }}</p>
        }
      </section>
    </st-analysis-state>
  `,
  styles: `:host { display: grid; gap: var(--sp-5); }`,
})
export class ActivityView {
  protected readonly kind = inject(new HostAttributeToken('kind')) as 'lifecycle' | 'stickiness';
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly pct = inject(I18n).pct;
  protected readonly draft = persisted<Draft>(this.kind === 'lifecycle' ? 'lq' : 'sq', { interval: 'day', event: '' }, undefined, (d) => ({ ...d, interval: oneOf(d.interval, ['day', 'week'], 'day') }));
  protected readonly intervals = computed(() => (['day', 'week'] as const).map((v) => ({ value: v, label: this.t('ana.period.' + v) })));
  protected readonly a = runAnalysis<LifecycleResult | StickinessResult>(this.kind, (filters) => {
    const d = this.draft();
    return { interval: d.interval, ...(d.event.trim() ? { event: d.event.trim() } : {}), filters };
  });
  protected readonly res = this.a.data;
  private readonly life = computed(() => (this.kind === 'lifecycle' ? (this.res() as LifecycleResult | null) : null));
  protected readonly sticky = computed(() => (this.kind === 'stickiness' ? (this.res() as StickinessResult | null) : null));
  protected readonly empty = computed(() => (this.sticky() ? this.sticky()!.totalUsers === 0 : !this.life() || KINDS.every((k) => this.life()![k].every((n) => !n)))); // the server gives every day of the period, at 0 when nobody came
  protected readonly labels = computed(() =>
    this.sticky() ? this.sticky()!.buckets.map((b) => '' + b.active) : (this.life()?.buckets ?? []).map((b) => bucketLabel(b, this.draft().interval, this.i18n.lang())));
  protected readonly series = computed(() => {
    const s = this.sticky(), l = this.life();
    if (s) return [{ name: this.t('ana.users'), values: s.buckets.map((b) => b.users) }];
    return l ? KINDS.map((k) => ({ name: this.t('paths.lc.' + k), values: l[k] })) : [];
  });
  protected patch(p: Partial<Draft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
