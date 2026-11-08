import { ChangeDetectionStrategy, Component, computed, inject, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ObserveApi, Ranked, bucketUnit, deltaPct, previousBounds, rangeBounds } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Button, Column, EmptyState, SegmentedControl, Skeleton, Stat, Table } from '../../ui';
import { countryName, valueOf } from '../observe/format';
import { bucketLabel } from '../analytics-shared/analysis';
import { LoadError } from '../observe/load-error';
import { ProjectGate } from '../observe/project-gate';
import { WIDE_FILTERS, everReceived } from '../observe/ever-received';
import { funnelLink } from '../funnels/funnels.logic';
import { HelpLink } from '../help/help-link';
import { SeriesChart } from '../analytics-shared/series-chart';

/** Overview (FR-UI, FR-ANA-07): animated counters with comparison, trend, and cookie-less web analytics. */
@Component({
  selector: 'st-overview-page',
  imports: [HelpLink, ProjectGate, Button, EmptyState, SeriesChart, LoadError, RouterLink, SegmentedControl, Skeleton, Stat, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('nav.overview') }}</h1><st-help-link view="overview" />
        <button st-button size="sm" variant="ghost" type="button" (click)="data.reload()" [loading]="data.isLoading()">{{ t('observe.refresh') }}</button>
      </div>

      @if (data.error()) {
        <st-load-error (retry)="data.reload()" />
      } @else if (empty() && received()) {
        <st-empty-state [title]="t('observe.filtered')" [description]="t('observe.filteredHint')">
          <button st-button variant="primary" type="button" (click)="filters.set(wide)">{{ t('observe.widen') }}</button>
        </st-empty-state>
      } @else if (empty() && received() === false) {
        <st-empty-state [title]="t('overview.empty')" [description]="t('overview.emptyHint')" [help]="'installer-sdk-web'">
          <a st-button variant="primary" routerLink="/settings/install" [queryParams]="filters.params()">{{ t('overview.install') }}</a>
        </st-empty-state>
      } @else {
        <st-skeleton [loading]="!data.hasValue()" [lines]="3">
          <div class="cq"><section class="card kpis" [attr.data-n]="stats().length" [attr.aria-label]="t('overview.counters')">
            @for (s of stats(); track s.key) {
              <st-stat [label]="s.label" [value]="s.value" [suffix]="s.suffix" [delta]="s.delta" [invert]="s.key === 'errors'" />
            }
          </section></div>
        </st-skeleton>

        <section class="card"><header class="card-head"><h3>{{ t('overview.trend') }}</h3></header>
          <st-series-chart [label]="t('overview.trend')" [labels]="labels()" [series]="series()" [loading]="data.isLoading()" /></section>

        <div class="tops">
          @for (top of tops(); track top.key) {
            <section class="card stack">
              <header class="card-head">
                <h3>{{ top.title }}</h3>
                @if (top.key === 'device') {
                  <st-segmented [options]="deviceOptions()" [(value)]="device" [label]="t('overview.device')" />
                }
              </header>
              <st-table [columns]="top.columns" [rows]="top.rows" [loading]="!data.hasValue()" [caption]="top.title" [emptyTitle]="t('observe.noData')">
                <ng-template #stCell let-row let-col="col">
                  @if (col.key === 'value') { <span class="val" [title]="row.label">{{ row.label }}</span> }
                  @else if (col.key === 'go') {
                    <span class="go">
                      <a routerLink="/heatmaps" [queryParams]="pageLink('p', row.label)" [attr.aria-label]="t('overview.toHeatmap', { page: row.label })">{{ t('nav.heatmaps') }}</a>
                      <a routerLink="/funnels" [queryParams]="pageLink('q', funnelLink('$pageview', row.label === '/' ? '' : row.label))" [attr.aria-label]="t('overview.toFunnel', { page: row.label })">{{ t('overview.funnel') }}</a>
                    </span>
                  } @else { {{ row[col.key] }} }
                </ng-template>
              </st-table>
            </section>
          }
        </div>
      }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    /* KPI strip: one card, no tile frames. Columns follow the tile count so the last row is never a lone tile. */
    .cq { container-type: inline-size; }
    .kpis { display: grid; gap: var(--sp-5) var(--sp-4); grid-template-columns: repeat(2, minmax(0, 1fr)); padding: var(--sp-4) var(--sp-5); }
    .kpis st-stat:last-child:nth-child(odd) { grid-column: 1 / -1; }
    @container (min-width: 560px) {
      .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .kpis[data-n='4'] { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      .kpis[data-n='5'] { grid-template-columns: repeat(6, minmax(0, 1fr)); }
      .kpis[data-n='5'] st-stat { grid-column: span 2; } .kpis[data-n='5'] st-stat:nth-child(n + 4) { grid-column: span 3; }
      .kpis st-stat:last-child:nth-child(odd) { grid-column: auto; }
    }
    @container (min-width: 960px) {
      .kpis[data-n='5'] { grid-template-columns: repeat(5, minmax(0, 1fr)); } .kpis[data-n='5'] st-stat, .kpis[data-n='5'] st-stat:nth-child(n + 4) { grid-column: auto; }
      .kpis[data-n='6'] { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    }
    .tops { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
    .go { display: inline-flex; gap: var(--sp-3); white-space: nowrap; font-size: var(--fs-13); }
    .val { display: inline-block; max-width: min(28ch, 40vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
  `,
})
export class OverviewPage {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  private readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);

  protected readonly device = signal('browsers');
  protected readonly deviceOptions = computed(() => ['browsers', 'systems', 'platforms'].map((v) => ({ value: v, label: this.t('overview.' + v) })));

  protected readonly data = resource({
    params: () => {
      const f = this.filters.value();
      return f.project ? { project: f.project, bounds: rangeBounds(f), env: f.env, version: f.version } : undefined;
    },
    loader: async ({ params: { project, bounds, env, version } }) => {
      const unit = bucketUnit(bounds);
      const cur = ObserveApi.filters(bounds, env, version), prev = ObserveApi.filters(previousBounds(bounds), env, version);
      const [web, before, trends] = await Promise.all([
        this.api.web(project, cur, unit), this.api.web(project, prev, unit),
        this.api.trends(project, cur, unit, [
          { id: 'A', event: '$pageview', math: 'unique' }, { id: 'B', event: '$pageview', math: 'total' }, { id: 'C', event: '$error', math: 'total' },
        ]),
      ]);
      return { web, before, trends, unit };
    },
  });

  protected readonly empty = computed(() => { const d = valueOf(this.data); return !!d && d.web.pageviews === 0 && d.web.sessions === 0 && !d.trends.series[2]?.total; });
  protected readonly received = everReceived(this.empty);
  protected readonly wide = WIDE_FILTERS;
  protected readonly funnelLink = funnelLink;
  /** Heatmap (?p=) or funnel (?q=) of one page, keeping the global filters. */
  protected pageLink(key: 'p' | 'q', value: string) { return { ...this.filters.params(), [key]: value }; }

  protected readonly stats = computed(() => {
    const d = valueOf(this.data);
    if (!d) return [];
    const errors = d.trends.series[2]?.total ?? 0, errorsBefore = d.trends.previous?.series[2]?.total ?? 0;
    const row = (key: string, value: number, before: number, suffix = '') => ({ key, label: this.t('overview.' + key), value, suffix, delta: deltaPct(value, before) });
    return [
      row('visitors', d.web.visitors, d.before.visitors), row('sessions', d.web.sessions, d.before.sessions),
      row('pageviews', d.web.pageviews, d.before.pageviews), row('errors', errors, errorsBefore),
      ...(d.web.bounceRate === null ? [] : [{ key: 'bounce', label: this.t('overview.bounce'), value: Math.round(d.web.bounceRate * 100), suffix: ' %', delta: null }]),
      ...(d.web.avgSessionSeconds === null ? [] : [{ key: 'avg', label: this.t('overview.avg'), value: Math.round(d.web.avgSessionSeconds), suffix: ' s', delta: null }]),
    ];
  });

  protected readonly labels = computed(() => { const d = valueOf(this.data); return d ? d.trends.buckets.map((b) => bucketLabel(b, d.unit, this.i18n.lang())) : []; });
  protected readonly series = computed(() => {
    const d = valueOf(this.data);
    if (!d) return [];
    const v = (a?: (number | null)[]) => (a ?? []).map((x) => x ?? 0);
    return [
      { name: this.t('overview.visitors'), values: v(d.trends.series[0].data) },
      { name: this.t('overview.pageviews'), values: v(d.trends.series[1].data) },
      ...(d.trends.previous ? [{ name: this.t('overview.previous'), values: v(d.trends.previous.series[0].data), dashed: true }] : []),
    ];
  });

  private readonly cols = (first: string): Column[] => [
    { key: 'value', label: first, hideLabel: true }, { key: 'visitors', label: this.t('overview.visitors'), num: true }, { key: 'pageviews', label: this.t('overview.pageviews'), num: true },
  ];
  private readonly rows = (r: Ranked[] | undefined, label: (v: string) => string = (v) => v) =>
    (r ?? []).map((x) => ({ label: label(x.value), visitors: this.i18n.number(x.visitors), pageviews: this.i18n.number(x.pageviews) }));

  protected readonly tops = computed(() => {
    const w = valueOf(this.data)?.web, lang = this.i18n.lang();
    return [
      { key: 'pages', title: this.t('overview.pages'), columns: [...this.cols(this.t('overview.page')), { key: 'go', label: this.t('overview.fromPage'), hideLabel: true }], rows: this.rows(w?.pages) },
      { key: 'sources', title: this.t('overview.sources'), columns: this.cols(this.t('overview.source')), rows: this.rows(w?.sources) },
      { key: 'countries', title: this.t('overview.countries'), columns: this.cols(this.t('overview.country')), rows: this.rows(w?.countries, (c) => countryName(c, lang)) },
      { key: 'device', title: this.t('overview.devices'), columns: this.cols(this.t('overview.' + this.device())), rows: this.rows(w?.[this.device() as 'browsers' | 'systems' | 'platforms']) },
    ];
  });
}
