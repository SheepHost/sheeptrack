import { ChangeDetectionStrategy, Component, effect, computed, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { ChartCard, EmptyState, Skeleton, Stat } from '../../ui';
import { Limits, OrganizationApi, Usage } from './organization.api';

const GB = 1024 ** 3;
const METRICS = [
  { key: 'events', limit: 'events_per_month', div: 1 }, { key: 'replay_sessions', limit: 'replay_sessions_per_month', div: 1 },
  { key: 'replay_bytes', limit: 'replay_bytes_per_month', div: GB }, { key: 'flag_evaluations', limit: null, div: 1 }, { key: 'projects', limit: 'projects', div: 1 },
] as const satisfies readonly { key: keyof Usage['usage']; limit: keyof Limits | null; div: number }[];

/** Share of each plan limit consumed (0..100+), for the chart. */
export const usagePercents = (u: Usage): { key: string; pct: number }[] =>
  METRICS.flatMap((m) => { const max = m.limit ? u.limits[m.limit] : undefined; return max ? [{ key: m.key, pct: Math.round((u.usage[m.key] / max) * 1000) / 10 }] : []; });

@Component({
  selector: 'st-organization-usage',
  imports: [ChartCard, EmptyState, Skeleton, Stat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <st-empty-state [title]="t('org.usage.failed')" />
    } @else {
      <st-skeleton [loading]="loading()" [lines]="5">
        @if (data(); as d) {
          <p class="muted small">{{ t('org.usage.period', { period: d.period }) }}</p>
          <div class="grid-cards">
            @for (m of metrics; track m.key) {
              <div class="card">
                <st-stat [label]="t('org.usage.' + m.key)" [value]="d.usage[m.key] / m.div" [suffix]="m.div > 1 ? ' GB' : ''" />
                <p class="muted small num">{{ limitText(d, m) }}</p>
              </div>
            }
          </div>
          <st-chart-card [title]="t('org.usage.chart')" [labels]="chartLabels()" [series]="chartSeries()" [loading]="loading()" [formatter]="pct" />
        }
      </st-skeleton>
    }
  `,
  styles: `:host { display: grid; gap: var(--sp-4); }`,
})
export class OrganizationUsage {
  readonly orgId = input.required<string>();
  private readonly api = inject(OrganizationApi);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly metrics = METRICS;
  protected readonly data = signal<Usage | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly pct = (v: number) => `${v} %`;
  private readonly percents = computed(() => (this.data() ? usagePercents(this.data()!) : []));
  protected readonly chartLabels = computed(() => this.percents().map((p) => this.t('org.usage.' + p.key)));
  protected readonly chartSeries = computed(() => (this.percents().length ? [{ name: this.t('org.usage.chartSeries'), values: this.percents().map((p) => p.pct) }] : []));

  constructor() {
    effect(() => {
      const id = this.orgId();
      untracked(async () => {
        this.loading.set(true); this.failed.set(false);
        try { this.data.set(await firstValueFrom(this.api.usage(id))); } catch { this.failed.set(true); } finally { this.loading.set(false); }
      });
    });
  }

  protected limitText(d: Usage, m: (typeof METRICS)[number]): string {
    const max = m.limit ? d.limits[m.limit] : undefined;
    return max === undefined ? this.t('org.usage.noLimit') : this.t('org.usage.limit', { n: this.i18n.number(max / m.div) });
  }
}
