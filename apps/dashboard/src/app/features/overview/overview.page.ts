import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Bounds, ObserveApi, Ranked, bucketUnit, deltaPct, previousBounds, rangeBounds } from '../../core/api-observe';
import { cohortFilter, GlobalFilters, localDay } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { mediaQuery } from '../../core/media';
import { Workspace } from '../../core/workspace';
import { Flame, Funnel, RefreshCw, TriangleAlert } from 'lucide-angular';
import { Button, Column, EmptyState, Icon, SegmentedControl, Select, Skeleton, SourceIcon, Stat, Table } from '../../ui';
import { countryName, fmtDuration, pageLabel, valueOf, visitorName } from '../observe/format';
import { bucketLabel } from '../analytics-shared/analysis';
import { annotationIndex } from '../insights/insights.logic';
import { FirstSteps } from './first-steps';
import { measuredBefore } from './overview.logic';
import { LoadError } from '../observe/load-error';
import { ProjectGate } from '../observe/project-gate';
import { WIDE_FILTERS, everReceived } from '../observe/ever-received';
import { funnelLink } from '../funnels/funnels.logic';
import { HelpLink } from '../help/help-link';
import { SeriesChart } from '../analytics-shared/series-chart';
import { AnalyticsApi, RankedRevenue, RevenueResult } from '../../core/api-analytics';
import { MoneyList } from '../revenue/money';
import { RevenueInvite } from '../revenue/revenue-invite';
import { moneyText, withRevenue } from '../revenue/revenue.logic';

/** How many of the latest sessions the overview lists. */
const RECENT = 5;

/**
 * Overview (FR-UI, FR-ANA-07): title with the project and period, the error alert when errors rose, animated counters with
 * comparison (the pressed one is the chart), the trend against the previous period, top pages next to the latest sessions,
 * then the other cookie-less web analytics tops.
 */
@Component({
  selector: 'st-overview-page',
  imports: [HelpLink, ProjectGate, Button, EmptyState, FirstSteps, Icon, NgTemplateOutlet, SeriesChart, LoadError, RouterLink, SegmentedControl, Select, Skeleton, SourceIcon, Stat, Table, MoneyList, RevenueInvite],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="head">
        <div class="ttl">
          <div class="h1row">
            <h1>{{ t('nav.overview') }}</h1><st-help-link view="overview" />
            <button st-button size="icon" variant="ghost" type="button" (click)="refresh()" [loading]="data.isLoading()" [attr.aria-label]="t('observe.refresh')" [title]="t('observe.refresh')"><st-icon [icon]="refreshIcon" [size]="18" /></button>
          </div>
          @if (subtitle()) { <p class="sub">{{ subtitle() }}</p> }
        </div>
        <!-- the one red surface of the screen: only while errors really rose against the previous period -->
        @if (alert(); as a) {
          <div class="alert" role="status">
            <st-icon class="warn" [icon]="icons.alert" [size]="16" />
            <span class="msg"><strong class="num">{{ a.title }}</strong><span class="cause num">{{ a.cause }}</span></span>
            <a class="see" routerLink="/errors" [queryParams]="filters.params()">{{ a.see }}</a>
          </div>
        }
      </div>

      @if (data.error()) {
        <st-load-error (retry)="refresh()" />
      } @else if (empty() && received()) {
        <st-empty-state [title]="t('observe.filtered')" [description]="t('observe.filteredHint')">
          <button st-button variant="primary" type="button" (click)="filters.set(wide)">{{ t('observe.widen') }}</button>
        </st-empty-state>
      } @else if (empty() && received() === false) {
        <st-first-steps (arrived)="started()" />
      } @else {
        <st-skeleton [loading]="!data.hasValue()" [lines]="3">
          <div class="cq"><section class="kpis" [attr.aria-label]="t('overview.counters')">
            @for (s of stats(); track s.key) {
              @if (s.metric) {
                <button class="tile" type="button" [class.alerting]="s.key === 'errors' && !!alert()" [attr.aria-pressed]="metric() === s.key" (click)="pick(s.key)">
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

        <!-- the chart sits straight on the page (no card), like the keynote's hero figure -->
        <section class="chart" aria-labelledby="ov-chart-title">
          <header class="ch-h"><h3 id="ov-chart-title">{{ chartTitle() }}</h3></header>
          <st-series-chart [label]="chartTitle()" [labels]="labels()" [series]="series()" kind="area" [smooth]="true" [points]="true" [height]="260" [loading]="data.isLoading()" [annotations]="notes()" />
        </section>

        <div class="lower-cq"><div class="lower">
          @if (tops()[0]; as pages) { <ng-container [ngTemplateOutlet]="topCard" [ngTemplateOutletContext]="{ $implicit: pages }" /> }

          @if (ws.can('view_replays')) {
          <section class="card stack sess-card">
            <header class="card-head">
              <h3>{{ recentTitle() }}</h3>
              <a class="more" routerLink="/sessions" [queryParams]="filters.params()">{{ allSessions() }}</a>
            </header>
            @if (recent.error()) {
              <st-load-error (retry)="recent.reload()" />
            } @else {
              <st-skeleton [loading]="!recent.hasValue()" [lines]="4">
                @if (sessions().length) {
                  <ul class="sess">
                    @for (s of sessions(); track s.id) {
                      <li><a [routerLink]="['/sessions', s.id]" [queryParams]="filters.params()" [title]="s.exact">
                        <span class="who-b">
                          <span class="who">{{ s.who }}</span>
                          <span class="meta num">{{ s.meta }}</span>
                          @if (s.page) { <span class="pg">{{ s.page }}</span> }
                        </span>
                        @if (s.mark) { <span class="mk" [class.err]="s.mark === 'error'"><i aria-hidden="true"></i><span class="mk-t">{{ s.markText }}</span></span> }
                        @else if (s.markText) { <span class="mk none">{{ s.markText }}</span> }
                        <span class="play" [class.off]="!s.hasReplay" aria-hidden="true">
                          @if (s.hasReplay) { <svg viewBox="0 0 12 12" width="12" height="12"><path d="M3 1.8v8.4L10 6z" fill="currentColor" /></svg> }
                        </span>
                      </a></li>
                    }
                  </ul>
                } @else {
                  <p class="none-yet small muted">{{ t('sessions.empty') }}</p>
                }
              </st-skeleton>
            }
          </section>
          }
        </div></div>

        <st-revenue-invite />
        <div class="tops">
          @for (top of tops().slice(1); track top.key) { <ng-container [ngTemplateOutlet]="topCard" [ngTemplateOutletContext]="{ $implicit: top }" /> }
        </div>
      }
    </div></st-project-gate>

    <ng-template #topCard let-top>
      <section class="card stack">
        <header class="card-head">
          <h3>{{ top.title }}</h3>
          <!-- a narrow card cannot show every label of the switch: a select chip takes its place -->
          @if (top.key === 'device') {
            <st-segmented class="sd" [options]="deviceOptions()" [(value)]="device" [label]="t('overview.device')" />
            <st-select class="pick pd" [chip]="true" [hideLabel]="true" [options]="deviceOptions()" [(value)]="device" [label]="t('overview.device')" />
          } @else if (top.key === 'utm') {
            <st-segmented class="su" [options]="utmOptions()" [(value)]="utm" [label]="t('overview.utmDimension')" />
            <st-select class="pick pu" [chip]="true" [hideLabel]="true" [options]="utmOptions()" [(value)]="utm" [label]="t('overview.utmDimension')" />
          }
        </header>
        <st-table [columns]="top.columns" [rows]="top.rows" [stack]="phone() && hasMoney() && (top.key === 'sources' || (top.key === 'utm' && utm() === 'campaigns'))" [loading]="!data.hasValue()" [caption]="top.title" [emptyTitle]="t(top.key === 'utm' ? 'overview.utmEmpty' : 'observe.noData')" [emptyText]="top.key === 'utm' ? t('overview.utmEmptyHint') : ''">
          <ng-template #stCell let-row let-col="col">
            @if (col.key === 'value' && (top.key === 'sources' || (top.key === 'utm' && utm() === 'campaigns'))) { <st-source-icon [label]="row.label" [campaign]="top.key === 'utm'" /> }
            @else if (col.key === 'value') { <span class="val" [title]="row.label">{{ row.label }}</span> }
            @else if (col.key === 'pageviews' && top.key === 'pages') { <span class="bar" aria-hidden="true" [style.width.px]="4 + row.share * 68"></span>{{ row.pageviews }} }
            @else if (col.key === 'go') {
              <span class="go">
                <a routerLink="/heatmaps" [queryParams]="pageLink('p', row.label)" [attr.aria-label]="t('overview.toHeatmap', { page: row.label })" [title]="t('nav.heatmaps')"><st-icon [icon]="icons.heatmap" [size]="16" /></a>
                <a routerLink="/funnels" [queryParams]="pageLink('q', funnelLink('$pageview', row.label === '/' ? '' : row.label))" [attr.aria-label]="t('overview.toFunnel', { page: row.label })" [title]="t('overview.funnel')"><st-icon [icon]="icons.funnel" [size]="16" /></a>
              </span>
            } @else if (col.key === 'revenue') { <st-money [amounts]="row.amounts" /> }
            @else { {{ row[col.key] }} }
          </ng-template>
        </st-table>
        @if (hasMoney() && (top.key === 'sources' || (top.key === 'utm' && utm() === 'campaigns'))) {
          @if (revenue.error()) { <st-load-error (retry)="revenue.reload()" /> } @else { <p class="small muted">{{ t('overview.revenueRule') }}</p> }
        }
      </section>
    </ng-template>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }

    /* Title (with the project and period under it) on the left, the alert on the right; the alert drops under the title when narrow */
    .head { display: flex; align-items: center; gap: var(--sp-3) var(--sp-5); flex-wrap: wrap; }
    .ttl { min-width: 0; margin-right: auto; }
    .h1row { display: flex; align-items: center; gap: var(--sp-1); }
    .h1row h1 { margin-right: var(--sp-1); }
    .sub { margin-top: var(--sp-1); color: var(--text-2); }

    .alert { display: flex; align-items: center; gap: var(--sp-3); min-width: 0; max-width: 100%; padding: 9px 9px 9px var(--sp-4); border-radius: 20px; background: var(--danger-tint); }
    .alert .warn { flex: none; color: var(--danger); }
    .alert .msg { display: flex; flex-direction: column; min-width: 0; }
    .alert strong { font-weight: 650; color: var(--danger-text); }
    .alert .cause { font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: var(--track-13); color: var(--text-2); }
    .alert .see { display: inline-flex; align-items: center; flex: none; min-height: var(--hit); padding: 0 13px; border-radius: var(--r-pill); background: var(--bg); color: var(--text);
      font-size: var(--fs-13); font-weight: 600; letter-spacing: var(--track-13); white-space: nowrap; text-decoration: none; transition: background-color var(--dur-instant) var(--ease); }
    .alert .see:hover { background: var(--surface-2); }
    @media (pointer: coarse) { .alert .see { min-height: 44px; } }
    @media (prefers-contrast: more) { .alert { border: 1px solid var(--danger); } }
    @media (max-width: 720px) { .alert { flex-basis: 100%; } .alert .msg { flex: 1 1 auto; } }

    /* Four tiles. The ones with a curve are buttons: the pressed one (teal tint, teal label) is what the chart below plots. */
    .cq { container-type: inline-size; }
    .kpis { display: grid; gap: 10px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @container (min-width: 640px) { .kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
    .tile { display: grid; align-content: start; min-width: 0; min-height: 90px; padding: 12px var(--sp-4) 13px; text-align: start; color: inherit; background: var(--surface); border: 0; border-radius: var(--r-card);
      transition: background-color var(--dur-instant) var(--ease), transform var(--dur-instant) var(--ease); }
    @supports (corner-shape: squircle) { .tile { corner-shape: squircle; border-radius: calc(var(--r-card) * 1.4); } }
    button.tile { cursor: pointer; }
    button.tile:hover { background: var(--surface-2); }
    button.tile:active { transform: scale(0.99); }
    button.tile[aria-pressed='true'] { background: var(--primary-tint); }
    /* st-stat renders the label and value: they are not stamped with this component's scope, hence ::ng-deep (kept under .tile) */
    button.tile[aria-pressed='true'] ::ng-deep .label { color: var(--primary-text); font-weight: 600; }
    /* the metric behind the alert keeps a normal tile, its number in red */
    .tile.alerting ::ng-deep .value { color: var(--danger-text); }
    /* a delta pill on the pressed tile would vanish into its tint: lift it onto the surface */
    button.tile[aria-pressed='true'] { --success-tint: var(--surface); --danger-tint: var(--surface); }
    @media (prefers-contrast: more) { .tile { box-shadow: inset 0 0 0 1px var(--border); } button.tile[aria-pressed='true'] { box-shadow: inset 0 0 0 2px var(--primary); } }
    @media (forced-colors: active) { .tile { border: 1px solid CanvasText; } button.tile[aria-pressed='true'] { outline: 2px solid Highlight; outline-offset: -3px; } }
    .details { margin-top: var(--sp-2); padding-inline: var(--sp-2); }

    .chart { display: grid; gap: var(--sp-2); min-width: 0; }
    .ch-h { display: flex; align-items: center; gap: var(--sp-5); min-height: var(--hit); }
    /* on the page, not in a card: the ring around the points matches the page */
    .chart st-series-chart { --chart-bg: var(--bg); }

    /* Top pages next to the latest sessions (wider table), then the other tops */
    .lower-cq { container-type: inline-size; }
    .lower { display: grid; gap: var(--sp-4); grid-template-columns: minmax(0, 1fr); }
    @container (min-width: 820px) { .lower { grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr); } }
    .tops { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); } .tops > :last-child:nth-child(odd) { grid-column: 1 / -1; }
    .card-head .more { display: inline-flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-2); margin-right: calc(var(--sp-2) * -1); border-radius: var(--r-pill);
      font-size: var(--fs-13); font-weight: 600; letter-spacing: var(--track-13); color: var(--primary-text); text-decoration: none; transition: background-color var(--dur-instant) var(--ease); }
    .card-head .more:hover { background: var(--hover); }
    /* Device and UTM switches: a select chip when the card is narrower than every label (widest labels, in French: 374px and 285px) */
    .pick { display: none; }
    @container (width < 381px) { .su { display: none; } .pu { display: block; } }
    @container (width < 291px) { .sd { display: none; } .pd { display: block; } }

    .go { display: inline-flex; gap: var(--sp-2); white-space: nowrap; font-size: var(--fs-13); }
    .go a { display: inline-grid; place-items: center; width: var(--hit); height: var(--hit); border-radius: var(--r-pill); color: var(--text-2); text-decoration: none; transition: background-color var(--dur-instant) var(--ease), color var(--dur-instant) var(--ease); }
    .go a:hover { background: var(--primary-tint); color: var(--primary-text); text-decoration: none; }
    .val { display: inline-block; max-width: min(28ch, 40vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    /* share of the busiest page, in the accent at reduced opacity (decorative: the number beside it is the data) */
    .bar { display: inline-block; height: 4px; margin-right: 10px; border-radius: 2px; background: var(--primary-text); opacity: .55; vertical-align: middle; }
    /* phones: the bar would push the visitors out of the card */
    @container (max-width: 400px) { .bar { display: none; } }
    @media (forced-colors: active) { .bar { background: CanvasText; } }

    /* Latest sessions: same row rhythm as the tables, a status marker, then a round play button */
    /* minmax(0, 1fr): the rows never grow to their one-line text; the name, meta and page ellipsize and the play button stays in the card */
    .sess { list-style: none; margin: 0 calc(var(--sp-3) * -1); padding: 0; display: grid; gap: 2px; grid-template-columns: minmax(0, 1fr); }
    /* both kinds of card (latest sessions, tops) adapt to their own width */
    .card { container-type: inline-size; }
    /* very narrow cards (a phone under 360px): the marker keeps its dot, its words stay for screen readers */
    @container (max-width: 270px) {
      .mk-t { position: absolute; width: 1px; height: 1px; overflow: hidden; opacity: 0; }
      .mk.none { display: none; }
    }
    .sess a { display: flex; align-items: center; gap: var(--sp-3); min-height: 64px; padding: var(--sp-2) 10px var(--sp-2) var(--sp-3); border-radius: 14px; color: inherit; text-decoration: none;
      transition: background-color var(--dur-fast) var(--ease); }
    .sess a:hover { background: var(--hover); text-decoration: none; }
    .sess a:focus-visible { outline-offset: -2px; }
    .who-b { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
    .who { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta, .pg { font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mk { flex: none; display: inline-flex; align-items: center; gap: 7px; font-size: var(--fs-12); letter-spacing: var(--track-12); font-weight: 600; color: var(--text-2); white-space: nowrap; }
    .mk i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 2.5px solid currentColor; }
    .mk.err { color: var(--text); }
    .mk.err i { width: 8px; height: 8px; border: 0; background: var(--danger); }
    .mk.none { font-weight: 500; }
    .play { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--bg); color: var(--text); transition: transform var(--dur-fast) var(--ease); }
    .play.off { background: none; }
    .sess a:hover .play:not(.off) { transform: scale(1.06); }
    .none-yet { padding: var(--sp-2) 0; }
  `,
})
export class OverviewPage {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  private readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  private readonly api = inject(ObserveApi);
  private readonly analytics = inject(AnalyticsApi);
  protected readonly ws = inject(Workspace);

  protected readonly refreshIcon = RefreshCw;
  protected readonly icons = { heatmap: Flame, funnel: Funnel, alert: TriangleAlert };
  /** Which counter the chart plots (the one pressed in the tiles). */
  protected readonly metric = signal<'visitors' | 'pageviews' | 'errors'>('visitors');
  private readonly metricIndex = { visitors: 0, pageviews: 1, errors: 2 } as const;
  protected pick(key: string): void { if (key === 'visitors' || key === 'pageviews' || key === 'errors') this.metric.set(key); }
  protected readonly device = signal('browsers');
  protected readonly utm = signal<'campaigns' | 'mediums' | 'terms' | 'contents'>('campaigns');
  protected readonly utmOptions = computed(() => (['campaigns', 'mediums', 'terms', 'contents'] as const).map((v) => ({ value: v, label: this.t('overview.utm.' + v) })));
  protected readonly deviceOptions = computed(() => ['browsers', 'systems', 'platforms'].map((v) => ({ value: v, label: this.t('overview.' + v) })));

  private readonly scope = () => {
    const f = this.filters.value();
    const p = this.ws.project(); // awaited: the period is made of days of its time zone
    return f.project && p ? { project: f.project, tz: p.timezone, range: f.range, from: f.from, to: f.to, env: f.env, version: f.version, cohorts: cohortFilter(f) } : undefined;
  };

  protected readonly data = resource({
    // The bounds are not a param: they are taken from the clock when the loader runs, so Refresh / Retry start from the current time.
    params: this.scope,
    loader: async ({ params: { project, tz, range, from, to, env, version, cohorts } }) => {
      const bounds = rangeBounds({ range, from, to }, new Date(), tz);
      const unit = bucketUnit(bounds);
      const cur = ObserveApi.filters(bounds, env, version, cohorts), prev = ObserveApi.filters(previousBounds(bounds, tz), env, version, cohorts);
      const [web, before, trends] = await Promise.all([
        this.api.web(project, cur, unit), this.api.web(project, prev, unit),
        this.api.trends(project, cur, unit, [
          { id: 'A', event: '$pageview', math: 'unique' }, { id: 'B', event: '$pageview', math: 'total' }, { id: 'C', event: '$error', math: 'total' },
        ]),
      ]);
      return { web, before, trends, unit, bounds, tz };
    },
  });

  /** The latest sessions of the period (any session: the play button shows only on those with a replay). Loaded apart: a failure here leaves the rest of the page up. */
  protected readonly recent = resource({
    // Sessions are replays: a custom role without view_replays does not get the card, nor the request.
    params: () => (this.ws.can('view_replays') ? this.scope() : undefined),
    loader: async ({ params: { project, tz, range, from, to, env, version, cohorts } }) => {
      const b = rangeBounds({ range, from, to }, new Date(), tz);
      const page = await this.api.sessions(project, {
        from: b.from.toISOString(), to: b.to.toISOString(), environment: env ?? undefined, appVersion: version ?? undefined, cohortIds: cohorts.cohortIds?.[0], excludeCohortIds: cohorts.excludeCohortIds?.[0], sort: 'startedAt', order: 'desc', limit: RECENT,
      });
      return Array.isArray(page?.items) ? page.items : [];
    },
  });

  /** Notes of the team on these dates ("new payment page"), drawn on the chart. Loaded apart: without them the page still reads. */
  private readonly annotations = resource({
    params: this.scope,
    loader: async ({ params: { project, tz, range, from, to } }) => {
      const b = rangeBounds({ range, from, to }, new Date(), tz);
      const list = await firstValueFrom(this.analytics.annotations(project, b.from.toISOString(), b.to.toISOString()));
      return Array.isArray(list) ? list : [];
    },
  });
  protected readonly notes = computed(() => {
    const d = valueOf(this.data);
    return d ? (valueOf(this.annotations) ?? []).flatMap((n) => { const index = annotationIndex(d.trends.buckets, n.ts, d.tz, d.unit); return index === null ? [] : [{ index, text: n.text }]; }) : [];
  });

  protected refresh(): void { this.data.reload(); this.recent.reload(); this.annotations.reload(); this.revenue.reload(); }

  /** False when the project was created during the previous period: comparing with a few hours of data gives "+4,558 %". */
  private readonly comparable = computed(() => {
    const d = valueOf(this.data);
    return !!d && measuredBefore(this.ws.project()?.createdAt, previousBounds(d.bounds, d.tz).from, d.trends.previous?.series?.[1]?.data);
  });

  /** Phones: with buyers and revenue the table is wider than the screen, so its rows become blocks. */
  protected readonly phone = mediaQuery('(max-width: 560px)');
  protected readonly hasMoney = computed(() => !!this.ws.project()?.revenue);
  /** Buyers and revenue per source and campaign, asked only when the project says what a purchase is. Loaded apart: it takes longer than the visits. */
  protected readonly revenue = resource({
    params: () => { const s = this.scope(), setting = this.ws.project()?.revenue; return s && setting ? { ...s, setting } : undefined; },
    loader: ({ params: { project, tz, range, from, to, env, version, cohorts } }) =>
      firstValueFrom(this.analytics.run<RevenueResult>(project, 'revenue', { filters: ObserveApi.filters(rangeBounds({ range, from, to }, new Date(), tz), env, version, cohorts) })),
  });

  protected readonly empty = computed(() => { const d = valueOf(this.data); return !!d && d.web.pageviews === 0 && d.web.sessions === 0 && !d.trends.series?.[2]?.total; });
  private readonly checked = everReceived(this.empty);
  /** Project whose first event came in while this page was open. */
  private readonly startedId = signal('');
  protected readonly received = computed(() => (this.startedId() && this.startedId() === this.ws.project()?.id ? true : this.checked()));
  protected started(): void { this.startedId.set(this.ws.project()?.id ?? ''); this.refresh(); }
  protected readonly wide = WIDE_FILTERS;
  protected readonly funnelLink = funnelLink;
  /** Heatmap (?p=) or funnel (?q=) of one page, keeping the global filters. */
  protected pageLink(key: 'p' | 'q', value: string) { return { ...this.filters.params(), [key]: value }; }

  /** "project · Thursday 10 – Wednesday 16 December": the period as loaded (hours shown for the hourly ranges). */
  protected readonly subtitle = computed(() => {
    const d = valueOf(this.data), name = this.ws.project()?.name ?? '';
    return [name, d ? this.period(d.bounds, d.unit, d.tz) : ''].filter(Boolean).join(' · ');
  });
  private period(b: Bounds, unit: 'hour' | 'day', timeZone?: string): string {
    const end = new Date(b.to.getTime() - 1); // `to` is exclusive (a custom range ends at the next midnight)
    const year = (d: Date) => localDay(d, timeZone).slice(0, 4), thisYear = year(new Date()), years = year(b.from) !== thisYear || year(end) !== thisYear;
    const o: Intl.DateTimeFormatOptions = unit === 'hour'
      ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
      : { weekday: 'long', day: 'numeric', month: 'long', ...(years ? { year: 'numeric' } : {}) };
    try { return new Intl.DateTimeFormat(this.i18n.lang(), { ...o, timeZone }).formatRange(b.from, end); } catch { return ''; }
  }

  /**
   * The alert: errors rose against the previous period (the same rise that turns the Errors tile's delta red; one that rounds to 0 % is none).
   * There is no alerting rule in the product: this is the real figure, nothing more.
   */
  protected readonly alert = computed(() => {
    const d = valueOf(this.data);
    if (!d || !this.comparable()) return null;
    const now = d.trends.series?.[2]?.total ?? 0, before = d.trends.previous?.series?.[2]?.total ?? 0, pct = deltaPct(now, before);
    if (!(now > before) || (pct !== null && pct <= 0)) return null;
    const rise = this.i18n.number(now - before), prev = this.i18n.number(before);
    return {
      title: this.t('overview.alert.title', { n: rise }),
      cause: this.t('overview.alert.previous', { n: prev }),
      see: this.t('overview.alert.see'),
    };
  });

  protected readonly stats = computed(() => {
    const d = valueOf(this.data);
    if (!d) return [];
    const errors = d.trends.series?.[2]?.total ?? 0, errorsBefore = d.trends.previous?.series?.[2]?.total ?? 0;
    const row = (key: string, value: number, before: number) =>
      ({ key, label: this.t('overview.' + key), value, suffix: '', delta: this.comparable() ? deltaPct(value, before) : null, metric: key in this.metricIndex });
    return [
      row('visitors', d.web.visitors, d.before.visitors), row('sessions', d.web.sessions, d.before.sessions),
      row('pageviews', d.web.pageviews, d.before.pageviews), row('errors', errors, errorsBefore),
    ];
  });

  /** Bounce rate and average session length: details of the session count, not tiles of their own. */
  protected readonly details = computed(() => {
    const w = valueOf(this.data)?.web, money = this.hasMoney() ? valueOf(this.revenue) : undefined;
    if (!w) return '';
    return [
      w.bounceRate === null ? '' : `${this.t('overview.bounce')} ${this.i18n.pct(w.bounceRate, 0)}`,
      w.avgSessionSeconds === null ? '' : `${this.t('overview.avg')} ${fmtDuration(w.avgSessionSeconds * 1000)}`,
      ...(money ? [`${this.t('overview.buyers')} ${this.i18n.number(money.buyers)}`, `${this.t('overview.revenue')} ${moneyText(money.amounts, this.i18n.money)}`] : []),
    ].filter(Boolean).join(' · ');
  });

  /** "Visitors per day" / "per hour". */
  protected readonly chartTitle = computed(() => this.t('overview.chart.' + (valueOf(this.data)?.unit ?? 'day'), { metric: this.t('overview.' + this.metric()) }));
  protected readonly labels = computed(() => { const d = valueOf(this.data); return d ? d.trends.buckets.map((b) => bucketLabel(b, d.unit, this.i18n.lang())) : []; });
  protected readonly series = computed(() => {
    const d = valueOf(this.data);
    if (!d) return [];
    const i = this.metricIndex[this.metric()];
    const v = (a?: (number | null)[]) => (a ?? []).map((x) => x ?? 0);
    return [
      { name: this.t('overview.currentPeriod'), values: v(d.trends.series[i]?.data) },
      ...(d.trends.previous && this.comparable() ? [{ name: this.t('overview.previousPeriod'), values: v(d.trends.previous.series[i]?.data), dashed: true }] : []),
    ];
  });

  protected readonly recentTitle = computed(() => this.t('overview.recentSessions'));
  protected readonly allSessions = computed(() => this.t('overview.allSessions'));
  /** A row per session: who, how long and when, where from (country, else system) and the entry page, and what went wrong if anything did. */
  protected readonly sessions = computed(() => {
    const lang = this.i18n.lang();
    return (valueOf(this.recent) ?? []).map((s) => {
      const mark: 'error' | 'rage' | null = s.errorCount > 0 ? 'error' : (s.rageClicks ?? 0) > 0 ? 'rage' : null;
      return {
        id: s.id, hasReplay: s.hasReplay, mark,
        who: visitorName(this.t, s.distinctId),
        meta: [fmtDuration(s.durationMs), this.i18n.recent(s.startedAt)].join(' · '),
        exact: this.i18n.date(s.startedAt),
        page: [s.country ? countryName(s.country, lang) : (s.os ?? s.platform), s.entryUrl ? this.t('overview.session.from', { page: pageLabel(this.t, s.entryUrl) }) : ''].filter(Boolean).join(' · '),
        markText: mark === 'error' ? this.t('sessions.tri.hasError.true') : mark === 'rage' ? this.t('sessions.tri.rageClick.true') : this.t('overview.session.calm'),
      };
    });
  });

  /** Page views first: the tops are ranked by them. */
  private readonly cols = (first: string, count = 'overview.pageviews'): Column[] => [
    { key: 'value', label: first, hideLabel: true, wrap: 'anywhere' }, { key: 'pageviews', label: this.t(count), num: true }, { key: 'visitors', label: this.t('overview.visitors'), num: true },
  ];
  private readonly rows = (r: Ranked[] | undefined, label: (v: string) => string = (v) => v) => {
    const max = Math.max(1, ...(r ?? []).map((x) => x.pageviews));
    return (r ?? []).map((x) => ({ label: label(x.value), visitors: this.i18n.number(x.visitors), pageviews: this.i18n.number(x.pageviews), share: Math.min(1, Math.max(0, x.pageviews / max)) }));
  };

  /** The same columns and rows with the buyers and the revenue. The page views give way to them on a narrow card. */
  private readonly moneyCols = (first: string, count?: string): Column[] => (this.hasMoney()
    ? [...this.cols(first, count).map((c): Column => (c.key === 'pageviews' ? { ...c, narrow: 'hide' } : c)), { key: 'buyers', label: this.t('overview.buyers'), num: true }, { key: 'revenue', label: this.t('overview.revenue'), num: true }]
    : this.cols(first, count));
  private readonly moneyRows = (r: Ranked[] | undefined, revenue: RankedRevenue[] | undefined) => {
    if (!this.hasMoney()) return this.rows(r);
    const n = (v: number | null) => (v === null ? '-' : this.i18n.number(v)), loaded = !!revenue;
    // "(none)" and "(direct)" are not campaigns; the visits without a source are "(direct)" in both lists.
    return withRevenue(r ?? [], revenue ?? [], ['(none)', ...(revenue === valueOf(this.revenue)?.campaigns ? ['(direct)'] : [])])
      .map((x) => ({ label: x.value, visitors: n(x.visitors), pageviews: n(x.pageviews), share: 0, buyers: x.revenue ? this.i18n.number(x.revenue.buyers) : loaded ? '0' : '-', amounts: x.revenue?.amounts ?? [] }));
  };

  protected readonly tops = computed(() => {
    const w = valueOf(this.data)?.web, lang = this.i18n.lang(), money = valueOf(this.revenue), campaigns = this.utm() === 'campaigns';
    const all = [
      { key: 'pages', title: this.t('overview.pages'), columns: [...this.cols(this.t('overview.page')), { key: 'go', label: this.t('overview.fromPage'), hideLabel: true, nowrap: true }], rows: this.rows(w?.pages) },
      { key: 'sources', title: this.t('overview.sources'), columns: this.moneyCols(this.t('overview.source'), 'overview.arrivals'), rows: this.moneyRows(w?.sources, money?.sources) },
      { key: 'utm', title: this.t('overview.utm'), columns: (campaigns ? this.moneyCols : this.cols)(this.t('overview.utm.' + this.utm())), rows: campaigns ? this.moneyRows(w?.campaigns, money?.campaigns) : this.rows(w?.[this.utm()]) },
      { key: 'countries', title: this.t('overview.countries'), columns: this.cols(this.t('overview.country')), rows: this.rows(w?.countries, (c) => countryName(c, lang)) },
      { key: 'device', title: this.t('overview.devices'), columns: this.cols(this.t('overview.' + this.device())), rows: this.rows(w?.[this.device() as 'browsers' | 'systems' | 'platforms']) },
    ];
    // A server without a location file knows no country: no empty card then.
    return all.filter((top) => top.key !== 'countries' || !w || w.countries.length > 0);
  });
}
