import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { map } from 'rxjs';
import { rangeDates, AnalyticsApi, Frustration, HeatmapClicks, HeatmapDevice, HeatmapPage, HeatmapScroll, HeatmapSnapshot } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { RouterLink } from '@angular/router';
import { Workspace } from '../../core/workspace';
import { Button, SegmentedControl, Stat, Table } from '../../ui';
import { analysis, oneOf, persisted } from '../analytics-shared/analysis';
import { AnalysisState } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';
import { HeatCanvas } from './heat-canvas';
import { HeatSnapshot } from './heat-snapshot';
import { HEAT_SCALE, MOBILE_SHEET_WIDTH, blobs, reachedAt, snapshotKey } from './heatmaps.logic';
import { HelpLink } from '../help/help-link';
import { PlayerFrame } from '../sessions/player-frame';
import { ProjectGate } from '../observe/project-gate';
import { everReceived } from '../observe/ever-received';

const HEAT_TABS = ['clicks', 'scroll', 'frustration'] as const;

/**
 * Heatmaps (FR-ADV): clicks on the page, scroll depth, rage / dead clicks.
 * Background choice: the DOM snapshot of a replay (rrweb FullSnapshot, shown by the sandboxed player in its 'page' view, paused on
 * the rendered page) when the server finds one: the sheet then has the recorded document's proportions and scrolls, so a click at
 * x / doc_w, y / doc_h lands on the same spot of the page. Otherwise a blank page with the 500x500 density grid scaled to the stage
 * (documented in the UI). The sheet is capped at the recorded document's width: a page recorded on a phone is shown at its own size, not stretched.
 */
@Component({
  selector: 'st-heatmaps-page',
  imports: [ProjectGate, HelpLink, AnalysisState, Button, RouterLink, SegmentedControl, Stat, Table, SeriesChart, HeatCanvas, HeatSnapshot],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head"><h1>{{ t('nav.heatmaps') }}</h1><st-help-link view="heatmaps" /></div>
      <section class="card editor">
        <div class="form-row">
          <label class="field grow"><span>{{ t('heatmaps.pattern') }}</span>
            <input class="f" list="hm-pages" [value]="pattern()" placeholder="/pricing, /products/*" (input)="pattern.set($any($event.target).value)" /></label>
          <div class="field"><span>{{ t('heatmaps.view') }}</span><st-segmented [options]="tabs()" [value]="tab()" [label]="t('heatmaps.view')" (valueChange)="tab.set($event)" /></div>
          @if (tab() !== 'frustration') {
            <div class="field"><span>{{ t('heatmaps.device') }}</span><st-segmented [options]="deviceOptions()" [value]="dev()" [label]="t('heatmaps.device')" (valueChange)="device.set($event)" /></div>
          }
        </div>
        <datalist id="hm-pages">@for (p of pages.data() ?? []; track p.urlPattern) { <option [value]="p.urlPattern"></option> }</datalist>
      </section>

      @switch (tab()) {
        @case ('scroll') {
          <st-analysis-state [loading]="scroll.loading()" [error]="scroll.error()" [hasData]="!!scroll.data() || !pattern().trim()" [empty]="!pattern().trim() || scroll.data()?.total === 0" [emptyTitle]="emptyTitle()" [emptyText]="pattern().trim() ? t('heatmaps.emptyText') : t('heatmaps.pickText')" (retry)="scroll.reload()">
            <div class="stats">
              <st-stat [label]="t('heatmaps.views')" [value]="scroll.data()?.total ?? 0" />
              @for (k of [25, 50, 75, 100]; track k) { <st-stat [label]="t('heatmaps.reached', { n: k })" [value]="round(reach(k) * 100)" [suffix]="i18n.pctSign()" /> }
            </div>
            <section class="card"><header class="card-head"><h2>{{ t('heatmaps.scrollDepth') }}</h2></header>
              <st-series-chart [label]="t('heatmaps.scrollDepth')" [labels]="depthLabels()" [series]="depthSeries()" kind="area"[loading]="scroll.loading()" [formatter]="pctFmt" /></section>
          </st-analysis-state>
        }
        @case ('frustration') {
          <st-analysis-state [loading]="frus.loading()" [error]="frus.error()" [hasData]="!!frus.data()" [empty]="frus.data()?.length === 0" [emptyTitle]="t('heatmaps.noFrustration')" [emptyText]="t('heatmaps.noFrustrationText')" (retry)="frus.reload()">
            <section class="card">
              <header class="card-head"><h2>{{ t('heatmaps.frustration') }}</h2></header>
              <st-table [columns]="frusCols()" [rows]="frusRows()" [caption]="t('heatmaps.frustration')" [clickable]="true" [stack]="true" (rowClick)="pick($event.path)" csvName="frustration">
                <ng-template #stCell let-row let-col="col">{{ col.num ? i18n.number(row[col.key]) : row[col.key] }}</ng-template>
              </st-table>
            </section>
          </st-analysis-state>
        }
        @default {
          <st-analysis-state [loading]="clicks.loading()" [error]="clicks.error()" [hasData]="!!clicks.data() || !pattern().trim()" [empty]="!pattern().trim() || clicks.data()?.total === 0" [emptyTitle]="emptyTitle()" [emptyText]="clicksEmptyText()" (retry)="clicks.reload()">
            <section class="card">
              <p class="small muted">{{ t('heatmaps.totalClicks', { n: i18n.number(clicks.data()?.total ?? 0) }) }} · {{ snapshot() ? t('heatmaps.fromReplay') : noDomain() ? t('heatmaps.blankDomain') : t('heatmaps.blank') }}</p>
              <p class="scale small muted"><span>{{ t('heatmaps.few') }}</span><i aria-hidden="true" [style.background]="scale"></i><span>{{ t('heatmaps.many') }}</span></p>
              <!-- The sheet has the recorded page's proportions: the replay frame and the click overlay share it and scroll together. -->
              <div class="stage" [class.blank]="!onPage()">
                <div class="sheet" [class.on-page]="onPage() && !!page()" [style.aspect-ratio]="onPage() && page() ? page()!.width + ' / ' + page()!.height : null" [style.max-width.px]="onPage() && page() ? page()!.width : blankWidth()">
                  @if (showSnapshot() && snapshot(); as s) {
                    <st-heat-snapshot [project]="s.project" [sessionId]="s.sessionId" [showSeq]="s.showSeq" [showAt]="s.showAt" [href]="s.href" (pageSize)="pageSize.set($event)" (failed)="failedKey.set($event)" />
                  }
                  <st-heat-canvas [blobs]="heatBlobs()" [label]="t('heatmaps.clicksLabel')" />
                </div>
              </div>
              @if (snapshotFailed()) { <button st-button type="button" (click)="failedKey.set('')">{{ t('heatmaps.retrySnapshot') }}</button> }
              @if (snapshot()) { <label class="chk"><input type="checkbox" [checked]="showSnapshot()" (change)="showSnapshot.set($any($event.target).checked)" />{{ t('heatmaps.showPage') }}</label> }
            </section>
          </st-analysis-state>
        }
      }

      <section class="card">
        <header class="card-head"><h2>{{ t('heatmaps.pages') }}</h2></header>
        <st-analysis-state [loading]="pages.loading()" [error]="pages.error()" [hasData]="!!pages.data()" [empty]="pages.data()?.length === 0" [emptyTitle]="received() ? t('heatmaps.noClicks') : t('heatmaps.noPages')" [emptyHelp]="'heatmaps'" [emptyText]="received() ? t('heatmaps.noClicksText') : t('heatmaps.noPagesText')" (retry)="pages.reload()">
          @if (received()) { <a empty-action st-button routerLink="/settings/consent" [queryParams]="filters.params()">{{ t('nav.consent') }}</a> }
          @if (received() === false) { <a empty-action st-button variant="primary" routerLink="/settings/install" [queryParams]="filters.params()">{{ t('overview.install') }}</a> }
          <st-table [columns]="pageCols()" [rows]="pageRows()" [caption]="t('heatmaps.pages')" [clickable]="true" (rowClick)="pick($event.urlPattern)" csvName="heatmap-pages">
            <ng-template #stCell let-row let-col="col">{{ col.num ? i18n.number(row[col.key]) : row[col.key] }}</ng-template>
          </st-table>
        </st-analysis-state>
      </section>
    </div></st-project-gate>
  `,
  styles: [`.scale { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); } .scale i { width: 96px; height: 8px; border-radius: 4px; }
    .editor { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3); } .grow { flex: 1 1 260px; }
    .editor .field { min-width: 0; max-width: 100%; } .editor .f { width: 100%; } .editor st-segmented { max-width: 100%; }
    /* phones: the view and device switches fill the card, three or two equal segments */
    @media (max-width: 480px) { .editor .field:has(> st-segmented) { flex: 1 1 100%; } .editor st-segmented { width: 100%; } }
    /* flat tonal tiles, like every card (DESIGN.md: no shadow on cards) */
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: var(--sp-4); } .stats > * { background: var(--surface); border-radius: var(--r-card); padding: var(--sp-4); }
    /* phones: views on a full row, then the four depths two by two (no tile left alone on the last row) */
    @media (max-width: 480px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .stats > :first-child { grid-column: 1 / -1; } }
    .stage { width: 100%; max-height: min(75vh, 900px); margin-block: var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-control); overflow: hidden auto; overscroll-behavior: contain; background: var(--surface); }
    .sheet { position: relative; width: 100%; height: min(70vh, 640px); margin-inline: auto; }
    /* Never wider than the recorded page (scale <= 1): a phone recording stays phone-sized and centred instead of blown up to the stage width. */
    .sheet.on-page { height: auto; box-shadow: 0 0 0 1px var(--border); }
    .stage:not(.blank) { background: var(--surface-2); }
    .stage.blank .sheet { background-image: linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px); background-size: 10% 10%; background-color: var(--surface-2); }
   `],
})
export class HeatmapsPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly project = computed(() => this.ws.project()?.id ?? null);
  protected readonly pattern = persisted<string>('p', '');
  protected readonly tab = persisted<string>('tab', 'clicks', undefined, (v) => oneOf(v, HEAT_TABS, 'clicks'));
  /** Layout the clicks and the page behind them are for: a phone and a desktop lay the same URL out differently. */
  protected readonly device = persisted<string>('device', 'desktop', undefined, (v) => oneOf(v, ['desktop', 'mobile'], 'desktop'));
  /** `device` comes from the URL: anything but 'mobile' reads as desktop. */
  protected readonly dev = computed<HeatmapDevice>(() => (this.device() === 'mobile' ? 'mobile' : 'desktop'));
  protected readonly showSnapshot = signal(true);
  protected readonly scale = HEAT_SCALE;
  /** Recorded document size reported by the player ('page' view), for the snapshot `key`. */
  protected readonly pageSize = signal<{ key: string; width: number; height: number } | null>(null);
  protected readonly failedKey = signal('');
  protected readonly pctFmt = (v: number) => `${Math.round(v)}${this.i18n.pctSign()}`;
  protected readonly round = (n: number) => Math.round(n * 10) / 10;
  protected readonly tabs = computed(() => HEAT_TABS.map((v) => ({ value: v, label: this.t('heatmaps.tab.' + v) })));
  /** Without a page behind it, a phone's heatmap is drawn on a phone-wide sheet rather than stretched to the stage. */
  protected readonly blankWidth = computed(() => (this.dev() === 'mobile' ? MOBILE_SHEET_WIDTH : null));
  /** Nothing for this device but clicks on the other one: say so rather than the generic "check the pattern and period". */
  protected readonly clicksEmptyText = computed(() => {
    if (!this.pattern().trim()) return this.t('heatmaps.pickText');
    const c = this.clicks.data(), other = this.dev() === 'mobile' ? 'desktop' : 'mobile';
    return c && c.device === this.dev() && c.total === 0 && c.devices[other] > 0 ? this.t('heatmaps.otherDevice', { device: this.t('heatmaps.device.' + other), n: this.i18n.number(c.devices[other]) }) : this.t('heatmaps.emptyText');
  });
  protected readonly emptyTitle = computed(() => (this.pattern().trim() ? this.t('heatmaps.noData') : this.t('heatmaps.pick')));

  protected readonly deviceOptions = computed(() => {
    const n = this.clicks.data()?.devices; // clicks per device, for the page and period on screen
    return (['desktop', 'mobile'] as const).map((v) => ({ value: v, label: n && this.tab() === 'clicks' ? `${this.t('heatmaps.device.' + v)} (${this.i18n.number(n[v])})` : this.t('heatmaps.device.' + v) }));
  });

  private readonly range = computed(() => rangeDates(this.filters.value(), new Date(), this.ws.project()?.timezone));
  private readonly base = computed(() => { const p = this.project(); return p ? { p, r: this.range() } : null; });
  private readonly withPattern = computed(() => { const b = this.base(), u = this.pattern().trim(); return b && u ? { ...b, u, d: this.dev() } : null; });

  protected readonly pages = analysis<{ p: string; r: { dateFrom: string; dateTo?: string } }, HeatmapPage[]>(this.base, (q) => this.api.heatPages(q.p, q.r), 0);
  protected readonly clicks = analysis<{ p: string; u: string; d: HeatmapDevice; r: { dateFrom: string; dateTo?: string } }, HeatmapClicks>(() => (this.tab() === 'clicks' ? this.withPattern() : null), (q) => this.api.heatClicks(q.p, q.u, q.d, q.r));
  protected readonly scroll = analysis<{ p: string; u: string; d: HeatmapDevice; r: { dateFrom: string; dateTo?: string } }, HeatmapScroll>(() => (this.tab() === 'scroll' ? this.withPattern() : null), (q) => this.api.heatScroll(q.p, q.u, q.d, q.r));
  protected readonly frus = analysis<{ p: string; r: { dateFrom: string; dateTo?: string } }, Frustration[]>(() => (this.tab() === 'frustration' ? this.base() : null), (q) => this.api.heatFrustration(q.p, q.r), 0);
  /** Without PLAYER_ORIGIN the player cannot draw a recorded page (see PlayerFrame): blank grid, no snapshot asked. */
  private readonly embed = inject(PlayerFrame).embed;
  protected readonly noDomain = computed(() => this.embed()?.external === false);
  /** 404 = no replay holds a snapshot of this page: we fall back to the blank density grid. */
  /** The page background comes from a replay: without view_replays (custom role) it is not requested and the blank grid shows. */
  protected readonly snap = analysis<{ p: string; u: string; d: HeatmapDevice }, HeatmapSnapshot & { project: string; pattern: string; device: HeatmapDevice }>(
    () => { const w = this.tab() === 'clicks' && this.ws.can('view_replays') && this.embed()?.external ? this.withPattern() : null; return w ? { p: w.p, u: w.u, d: w.d } : null; },
    (q) => this.api.heatSnapshot(q.p, q.u, q.d).pipe(map((s) => ({ ...s, project: q.p, pattern: q.u, device: q.d }))));

  /** Snapshot answered for the project, page and device on screen (the previous one stays in `snap` until the next answer). */
  private readonly snapCurrent = computed(() => { const s = this.snap.data(); return s && s.project === this.project() && s.pattern === this.pattern().trim() && s.device === this.dev() ? s : undefined; });
  /** Replay background in use: none when the server has no snapshot or the player could not load it. */
  protected readonly snapshot = computed(() => { const s = this.snapCurrent(); return s && snapshotKey(s) !== this.failedKey() ? s : undefined; });
  /** The player could not load the snapshot: the blank grid stays, with a retry (clears the failure and remounts the frame). */
  protected readonly snapshotFailed = computed(() => { const s = this.snapCurrent(); return !!s && snapshotKey(s) === this.failedKey(); });
  /** Size of the page shown; null until the player reports it for the current snapshot (the sheet keeps its default height). */
  protected readonly page = computed(() => { const p = this.pageSize(), s = this.snapshot(); return p && s && p.key === snapshotKey(s) ? p : null; });
  protected readonly onPage = computed(() => this.showSnapshot() && !!this.snapshot());
  protected readonly received = everReceived(() => this.pages.data()?.length === 0);
  /** Bins of the device on screen only: the previous device's stay in `clicks` until the next answer, on another grid. */
  protected readonly heatBlobs = computed(() => { const c = this.clicks.data(); return c && c.device === this.dev() ? blobs(c.points, c.grid) : []; });
  protected readonly depthLabels = computed(() => (this.scroll.data()?.depth ?? []).map((d) => `${d.pct}${this.i18n.pctSign()}`));
  protected readonly depthSeries = computed(() => [{ name: this.t('heatmaps.reachedShare'), values: (this.scroll.data()?.depth ?? []).map((d) => d.share * 100) }]);
  protected reach = (k: number) => reachedAt(this.scroll.data()?.depth ?? [], k);

  protected readonly pageCols = computed(() => [{ key: 'urlPattern', label: this.t('heatmaps.page'), wrap: 'anywhere' as const }, { key: 'clicks', label: this.t('heatmaps.clicks'), num: true }, { key: 'pageViewsWithScroll', label: this.t('heatmaps.views'), num: true }]);
  protected readonly pageRows = computed(() => (this.pages.data() ?? []));
  protected readonly frusCols = computed(() => [
    { key: 'path', label: this.t('heatmaps.page'), wrap: 'anywhere' as const }, { key: 'rageClicks', label: this.t('heatmaps.rage'), num: true }, { key: 'deadClicks', label: this.t('heatmaps.dead'), num: true },
    { key: 'errorClicks', label: this.t('heatmaps.error'), num: true },
    // phones: one block per page with its three click counts; sessions and the top elements stay in the CSV and on wider screens
    { key: 'sessions', label: this.t('ana.sessions'), num: true, narrow: 'hide' as const }, { key: 'top', label: this.t('heatmaps.topElements'), narrow: 'hide' as const },
  ]);
  protected readonly frusRows = computed(() => (this.frus.data() ?? []).map((f) => ({ ...f, top: f.selectors.slice(0, 3).map((s) => `${s.selector} (${s.rageClicks + s.deadClicks + s.errorClicks})`).join(', ') })));
  protected readonly pct = this.i18n.pct;

  constructor() {
    effect(() => { if (this.pattern()) this.showSnapshot.set(true); });
    // Opens on the most clicked page of the project instead of an empty form; a field the reader cleared stays empty.
    effect(() => {
      const first = this.pages.data()?.find((p) => p.clicks > 0)?.urlPattern, project = this.project();
      if (!first || !project || this.opened === project) return;
      this.opened = project;
      if (!this.pattern()) this.pattern.set(first);
    });
  }
  private opened: string | null = null;
  protected pick(p: string) { this.pattern.set(p); this.tab.set('clicks'); }
}
