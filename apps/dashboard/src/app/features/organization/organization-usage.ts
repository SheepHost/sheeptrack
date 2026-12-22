import { ChangeDetectionStrategy, Component, effect, computed, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { EmptyState, SegmentedControl, Skeleton, Stat } from '../../ui';
import { bucketLabel } from '../analytics-shared/analysis';
import { SeriesChart } from '../analytics-shared/series-chart';
import { byteParts, formatBytes } from '../admin/admin.logic';
import { Entitlements } from './entitlements';
import { AiUsageInfo, Limits, OrganizationApi, Usage } from './organization.api';

const GB = 1024 ** 3;
const METRICS = [
  { key: 'events', limit: 'events_per_month', div: 1 }, { key: 'replay_sessions', limit: 'replay_sessions_per_month', div: 1 },
  { key: 'replay_bytes', limit: 'replay_bytes_per_month', div: GB }, { key: 'flag_evaluations', limit: null, div: 1 }, { key: 'projects', limit: 'projects', div: 1 },
] as const satisfies readonly { key: keyof Usage['usage']; limit: keyof Limits | null; div: number }[];

/** Share of each plan limit consumed (0..100+), for the chart. */
/** Counters charted per day (`projects` is a gauge, not a daily flow). */
const DAILY = METRICS.filter((m) => m.key !== 'projects');
type DailyKey = (typeof DAILY)[number]['key'];

/** One value per day for a counter (missing counter = 0, labels in the language of the page), in GB for the replay volume; empty when the server sent no `daily`. */
export const dailySeries = (u: Usage, key: DailyKey, lang: string): { labels: string[]; values: number[] } => {
  const div = DAILY.find((m) => m.key === key)!.div, days = u.daily ?? [];
  return { labels: days.map((d) => bucketLabel(d.day, 'day', lang)), values: days.map((d) => Math.round(((d[key] ?? 0) / div) * 100) / 100) };
};

export const usagePercents = (u: Usage): { key: string; pct: number }[] =>
  METRICS.flatMap((m) => { const max = m.limit ? u.limits[m.limit] : undefined; return max ? [{ key: m.key, pct: Math.round((u.usage[m.key] / max) * 1000) / 10 }] : []; });

@Component({
  selector: 'st-organization-usage',
  imports: [EmptyState, SegmentedControl, SeriesChart, Skeleton, Stat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <st-empty-state [title]="t('org.usage.failed')" />
    } @else {
      <st-skeleton [loading]="loading()" [lines]="5">
        @if (data(); as d) {
          <!-- st-skeleton does not pass the host gap on: this stack spaces the cards -->
          <div class="stack usage">
          <p class="muted small">{{ t('org.usage.period', { period: d.period }) }}</p>
          <div class="grid-cards">
            @for (m of metrics; track m.key) {
              <div class="card">
                @let f = figure(m.key, d.usage[m.key]);
                <st-stat [label]="t('org.usage.' + m.key)" [value]="f.value" [suffix]="f.suffix" />
                <p class="muted small num">{{ limitText(d, m) }}</p>
              </div>
            }
            @if (ai(); as a) {
              <div class="card" data-test="usage-ai">
                <st-stat [label]="t('org.usage.ai_summaries')" [value]="a.used" />
                <p class="muted small num">{{ a.configured ? t('org.usage.limit', { n: i18n.number(a.cap) }) : t('org.usage.aiNotConfigured') }}</p>
              </div>
            }
          </div>
          <section class="card"><header class="card-head"><h3>{{ t('org.usage.chart') }}</h3></header>
            <st-series-chart [label]="t('org.usage.chart')" [labels]="chartLabels()" [series]="chartSeries()" [loading]="loading()" [formatter]="pct" /></section>
          @if (d.daily?.length) {
            <div class="scroll"><st-segmented [label]="t('org.usage.dailyMetric')" [options]="dailyOptions()" [(value)]="dailyKey" /></div>
            <section class="card"><header class="card-head"><h3>{{ t('org.usage.daily') + ' - ' + t('org.usage.' + dailyKey()) }}</h3></header>
              <st-series-chart [label]="t('org.usage.daily') + ' - ' + t('org.usage.' + dailyKey())" [labels]="daily().labels"
                [series]="[{ name: t('org.usage.' + dailyKey()), values: daily().values }]" [loading]="loading()" /></section>
          }
          </div>
        }
      </st-skeleton>
    }
  `,
  // minmax(0, 1fr): the implicit auto track would widen to the content and push the page past a phone screen
  styles: `:host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); } .usage { gap: var(--sp-4); } .scroll { overflow-x: auto; }`,
})
export class OrganizationUsage {
  readonly orgId = input.required<string>();
  private readonly api = inject(OrganizationApi);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly ent = inject(Entitlements);
  protected readonly metrics = METRICS;
  /** AI summaries of the month (module ai_replay), null when the organization does not have the module or it cannot be read. */
  protected readonly ai = signal<AiUsageInfo | null>(null);
  private readonly aiOn = computed(() => this.ent.state() === 'ready' && !this.ent.locked('ai_replay'));
  protected readonly data = signal<Usage | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly dailyKey = signal<string>('events');
  protected readonly dailyOptions = computed(() => DAILY.map((m) => ({ value: m.key, label: this.t('org.usage.' + m.key) })));
  protected readonly daily = computed(() => (this.data() ? dailySeries(this.data()!, this.dailyKey() as DailyKey, this.i18n.lang()) : { labels: [], values: [] }));
  protected readonly pct = (v: number) => `${v}${this.i18n.pctSign()}`;
  private readonly percents = computed(() => (this.data() ? usagePercents(this.data()!) : []));
  protected readonly chartLabels = computed(() => this.percents().map((p) => this.t('org.usage.' + p.key)));
  protected readonly chartSeries = computed(() => (this.percents().length ? [{ name: this.t('org.usage.chartSeries'), values: this.percents().map((p) => p.pct) }] : []));

  constructor() {
    effect(() => {
      const id = this.orgId();
      untracked(async () => {
        this.loading.set(true); this.failed.set(false);
        const stale = () => id !== this.orgId();
        try { const u = await firstValueFrom(this.api.usage(id)); if (!stale()) this.data.set(u); } catch { if (!stale()) this.failed.set(true); } finally { if (!stale()) this.loading.set(false); }
      });
    });
    effect(() => {
      const id = this.orgId(), on = this.aiOn();
      untracked(async () => {
        this.ai.set(null);
        if (!on) return;
        try { const a = await firstValueFrom(this.api.aiUsage(id)); if (id === this.orgId()) this.ai.set(a); } catch { /* optional figure: the other counters stand alone */ }
      });
    });
  }

  /** The replay volume in the unit that suits it ("512 Mo", "1,5 Go"); the other counters as they are. */
  protected figure(key: string, n: number): { value: number; suffix: string } {
    if (key !== 'replay_bytes') return { value: n, suffix: '' };
    const { value, unit } = byteParts(this.i18n.lang(), n);
    return { value, suffix: '\u00a0' + unit };
  }

  protected limitText(d: Usage, m: (typeof METRICS)[number]): string {
    const max = m.limit ? d.limits[m.limit] : undefined;
    return max === undefined ? this.t('org.usage.noLimit') : this.t('org.usage.limit', { n: m.key === 'replay_bytes' ? formatBytes(this.i18n.lang(), max) : this.i18n.number(max) });
  }
}
