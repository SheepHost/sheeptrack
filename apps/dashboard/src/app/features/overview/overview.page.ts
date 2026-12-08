import { ChangeDetectionStrategy, Component, computed, inject, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ObserveApi, Ranked, bucketUnit, deltaPct, previousBounds, rangeBounds } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Flame, Funnel, RefreshCw } from 'lucide-angular';
import { Button, Column, EmptyState, Icon, SegmentedControl, Skeleton, SourceIcon, Stat, Table } from '../../ui';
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
  imports: [HelpLink, ProjectGate, Button, EmptyState, Icon, SeriesChart, LoadError, RouterLink, SegmentedControl, Skeleton, SourceIcon, Stat, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('nav.overview') }}</h1><st-help-link view="overview" />
        <button st-button size="icon" variant="ghost" type="button" (click)="data.reload()" [loading]="data.isLoading()" [attr.aria-label]="t('observe.refresh')" [title]="t('observe.refresh')"><st-icon [icon]="refreshIcon" [size]="18" /></button>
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
          <div class="cq"><section class="kpis" [attr.aria-label]="t('overview.counters')">
            @for (s of stats(); track s.key) {
              @if (s.metric) {
                <button class="tile" type="button" [attr.aria-pressed]="metric() === s.key" (click)="pick(s.key)">
                  <st-stat [label]="s.label" [value]="s.value" [suffix]="s.suffix" [delta]="s.delta" [invert]="s.key === 'errors'" />
                </button>
              } @else {
                <div class="tile static">
                  <st-stat [label]="s.label" [value]="s.value" [suffix]="s.suffix" [delta]="s.delta" [invert]="s.key === 'errors'" />
                </div>
              }
            }
          </section>
          @if (details()) { <p class="details small muted">{{ details() }}</p> }
          </div>
        </st-skeleton>

        <section class="card"><header class="card-head"><h3>{{ chartTitle() }}</h3></header>
          <st-series-chart [label]="chartTitle()" [labels]="labels()" [series]="series()" [loading]="data.isLoading()" /></section>

        <div class="tops">
          @for (top of tops(); track top.key) {
            <section class="card stack">
              <header class="card-head">
                <h3>{{ top.title }}</h3>
                @if (top.key === 'device') {
                  <st-segmented [options]="deviceOptions()" [(value)]="device" [label]="t('overview.device')" />
                } @else if (top.key === 'utm') {
                  <st-segmented [options]="utmOptions()" [(value)]="utm" [label]="t('overview.utmDimension')" />
                }
              </header>
              <st-table [columns]="top.columns" [rows]="top.rows" [loading]="!data.hasValue()" [caption]="top.title" [emptyTitle]="t('observe.noData')">
                <ng-template #stCell let-row let-col="col">
                  @if (col.key === 'value' && (top.key === 'sources' || (top.key === 'utm' && utm() === 'campaigns'))) { <st-source-icon [label]="row.label" [campaign]="top.key === 'utm'" /> }
                  @else if (col.key === 'value') { <span class="val" [title]="row.label">{{ row.label }}</span> }
                  @else if (col.key === 'go') {
                    <span class="go">
                      <a routerLink="/heatmaps" [queryParams]="pageLink('p', row.label)" [attr.aria-label]="t('overview.toHeatmap', { page: row.label })" [title]="t('nav.heatmaps')"><st-icon [icon]="icons.heatmap" [size]="16" /></a>
                      <a routerLink="/funnels" [queryParams]="pageLink('q', funnelLink('$pageview', row.label === '/' ? '' : row.label))" [attr.aria-label]="t('overview.toFunnel', { page: row.label })" [title]="t('overview.funnel')"><st-icon [icon]="icons.funnel" [size]="16" /></a>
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
    /* Four tiles. The ones with a curve are buttons: the pressed one is what the chart below plots. */
    .cq { container-type: inline-size; }
    .kpis { display: grid; gap: var(--sp-3); grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @container (min-width: 640px) { .kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
    .tile { display: grid; align-content: start; gap: var(--sp-2); min-width: 0; padding: var(--sp-4) var(--sp-5); text-align: start; color: inherit; background: var(--surface); border: 2px solid transparent; border-radius: var(--r-card);
      transition: background-color var(--dur-instant) var(--ease), border-color var(--dur-instant) var(--ease), transform var(--dur-instant) var(--ease); }
    button.tile { cursor: pointer; }
    button.tile:hover { background: color-mix(in srgb, var(--surface) 90%, var(--primary)); }
    button.tile:active { transform: scale(0.99); }
    button.tile[aria-pressed='true'] { background: var(--primary-tint); border-color: var(--primary); }
    .details { margin-top: var(--sp-2); padding-inline: var(--sp-2); }
    /* a delta pill on the pressed tile would vanish into its tint: lift it onto the surface */
    button.tile[aria-pressed='true'] { --success-tint: var(--surface); --danger-tint: var(--surface); }
    .tops { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
    .go { display: inline-flex; gap: var(--sp-2); white-space: nowrap; font-size: var(--fs-13); }
    .go a { display: inline-grid; place-items: center; width: var(--hit); height: var(--hit); border-radius: var(--r-pill); color: var(--text-2); text-decoration: none; transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    .go a:hover { background: var(--primary-tint); color: var(--primary-text); text-decoration: none; }
    .val { display: inline-block; max-width: min(28ch, 40vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
  `,
})
export class OverviewPage {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  private readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);

  protected readonly refreshIcon = RefreshCw;
  protected readonly icons = { heatmap: Flame, funnel: Funnel };
  /** Which counter the chart plots (the one pressed in the tiles). */
  protected readonly metric = signal<'visitors' | 'pageviews' | 'errors'>('visitors');
  private readonly metricIndex = { visitors: 0, pageviews: 1, errors: 2 } as const;
  protected pick(key: string): void { if (key === 'visitors' || key === 'pageviews' || key === 'errors') this.metric.set(key); }
  protected readonly chartTitle = computed(() => this.t('overview.' + this.metric()));
  protected readonly device = signal('browsers');
  protected readonly utm = signal<'campaigns' | 'mediums' | 'terms' | 'contents'>('campaigns');
  protected readonly utmOptions = computed(() => (['campaigns', 'mediums', 'terms', 'contents'] as const).map((v) => ({ value: v, label: this.t('overview.utm.' + v) })));
  protected readonly deviceOptions = computed(() => ['browsers', 'systems', 'platforms'].map((v) => ({ value: v, label: this.t('overview.' + v) })));

  protected readonly data = resource({
    // The bounds are not a param: they are taken from the clock when the loader runs, so Refresh / Retry start from the current time.
    params: () => {
      const f = this.filters.value();
      return f.project ? { project: f.project, range: f.range, from: f.from, to: f.to, env: f.env, version: f.version } : undefined;
    },
    loader: async ({ params: { project, range, from, to, env, version } }) => {
      const bounds = rangeBounds({ range, from, to });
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
    const row = (key: string, value: number, before: number) =>
      ({ key, label: this.t('overview.' + key), value, suffix: '', delta: deltaPct(value, before), metric: key in this.metricIndex });
    return [
      row('visitors', d.web.visitors, d.before.visitors), row('sessions', d.web.sessions, d.before.sessions),
      row('pageviews', d.web.pageviews, d.before.pageviews), row('errors', errors, errorsBefore),
    ];
  });

  /** Bounce rate and average session length: details of the session count, not tiles of their own. */
  protected readonly details = computed(() => {
    const w = valueOf(this.data)?.web;
    if (!w) return '';
    return [
      w.bounceRate === null ? '' : `${this.t('overview.bounce')} ${this.i18n.number(Math.round(w.bounceRate * 100))} %`,
      w.avgSessionSeconds === null ? '' : `${this.t('overview.avg')} ${this.i18n.number(Math.round(w.avgSessionSeconds))} s`,
    ].filter(Boolean).join(' · ');
  });

  protected readonly labels = computed(() => { const d = valueOf(this.data); return d ? d.trends.buckets.map((b) => bucketLabel(b, d.unit, this.i18n.lang())) : []; });
  protected readonly series = computed(() => {
    const d = valueOf(this.data);
    if (!d) return [];
    const i = this.metricIndex[this.metric()];
    const v = (a?: (number | null)[]) => (a ?? []).map((x) => x ?? 0);
    return [
      { name: this.t('overview.currentPeriod'), values: v(d.trends.series[i]?.data) },
      ...(d.trends.previous ? [{ name: this.t('overview.previousPeriod'), values: v(d.trends.previous.series[i]?.data), dashed: true }] : []),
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
      { key: 'pages', title: this.t('overview.pages'), columns: [...this.cols(this.t('overview.page')), { key: 'go', label: this.t('overview.fromPage'), hideLabel: true, actions: true }], rows: this.rows(w?.pages) },
      { key: 'sources', title: this.t('overview.sources'), columns: this.cols(this.t('overview.source')), rows: this.rows(w?.sources) },
      { key: 'utm', title: this.t('overview.utm'), columns: this.cols(this.t('overview.utm.' + this.utm())), rows: this.rows(w?.[this.utm()]) },
      { key: 'countries', title: this.t('overview.countries'), columns: this.cols(this.t('overview.country')), rows: this.rows(w?.countries, (c) => countryName(c, lang)) },
      { key: 'device', title: this.t('overview.devices'), columns: this.cols(this.t('overview.' + this.device())), rows: this.rows(w?.[this.device() as 'browsers' | 'systems' | 'platforms']) },
    ];
  });
}
