import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, resource, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom, map } from 'rxjs';
import { ObserveApi, Page, SessionRow, rangeBounds } from '../../core/api-observe';
import { FlagsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { ListFilter } from 'lucide-angular';
import { Badge, Button, Column, Icon, Input, Option, Select, Sheet, Table, Toasts } from '../../ui';
import { Autocomplete } from '../observe/autocomplete';
import { countryName, fmtDuration, pageLabel, valueOf, visitorName } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { PLAYLIST_NAME_MAX, SORTS, SessionFilters, TEXT_KEYS, TRI_KEYS, TextKey, TriKey, activeCount, countryOptions, durationKey, durationPatch, flagFilterOptions, frustrationTone, nextTri, parseSessionFilters, savedFilterParams, serializeSessionFilters, toSessionQuery, withCurrent } from './sessions.logic';
import { ListPager, listPager, listReturn } from './list-return';
import { QUEUE_NAV_STATE, ReplayQueue } from './replay-queue';
import { SessionsTabs } from './sessions-tabs';
import { ProjectGate } from '../observe/project-gate';
import { WIDE_FILTERS, everReceived } from '../observe/ever-received';
import { HelpLink } from '../help/help-link';

/** Open-ended criteria, behind "More criteria": typed freely, with suggestions taken from the project's own data. Closed sets are dropdowns or chips. */
const TEXT_FIELDS: TextKey[] = ['url', 'distinctId', 'errorText', 'clickedSelector', 'device'];
const DURATION_KEYS = ['lt30', '30to300', 'gt300', 'gt900'] as const;
const PANEL_TRI: TriKey[] = ['hasError', 'rageClick', 'errorClick', 'hasReplay'];
type ListPage = Page<SessionRow> & { query: ReturnType<typeof toSessionQuery> };
const LIVE_REFRESH_MS = 15_000;
/** Phones, tablets and small laptops (the sidebar leaves ~700px at 1024): the nine-column table does not fit, the two-line rows do. */
const PHONE_QUERY = '(max-width: 1100px)';

/** Session list (FR-RPW-07): filters and sort live in the URL, cursor pagination with Previous / Next. */
@Component({
  selector: 'st-sessions-page',
  imports: [HelpLink, ProjectGate, Autocomplete, Badge, Button, Icon, Input, LoadError, RouterLink, Select, SessionsTabs, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate capability="view_replays">@if (ws.can('view_replays')) {<div class="page">
      <div class="page-head">
        <h1>{{ t('nav.sessions') }}</h1><st-help-link view="sessions" />
      </div>
      <!-- Under the title on both pages (Replays and Playlists): the switch stays at the same place when you change tab. -->
      <st-sessions-tabs active="list" />

      <div class="chips" role="group" [attr.aria-label]="t('sessions.filters')">
        @for (k of topTri(); track k) {
          <button class="chip" type="button" [attr.aria-pressed]="f()[k] !== null" (click)="cycle(k)">{{ triLabel(k) }}</button>
        }
        <button class="chip" type="button" [attr.aria-expanded]="panelOpen()" aria-controls="s-filters" (click)="panel.set(!panelOpen())">
          <st-icon [icon]="filterIcon" [size]="16" /> {{ t('sessions.filters') }}@if (count()) { <st-badge tone="primary">{{ count() }}</st-badge> }
        </button>
        <span class="grow"></span>
        @if (ws.canWrite() && count()) { <button st-button size="sm" variant="ghost" type="button" (click)="saveOpen.set(true)">{{ t('playlists.saveFilters') }}</button> }
        <st-select [chip]="true" [options]="sortOptions()" [value]="f().sort" (valueChange)="patch({ sort: $any($event) })" [label]="t('sessions.sort')" [hideLabel]="true" />
        <st-select [chip]="true" [options]="orderOptions()" [value]="f().order" (valueChange)="patch({ order: $any($event) })" [label]="t('sessions.order')" [hideLabel]="true" />
      </div>

      @if (f().playlist) {
        <div class="card scope row">
          <span class="scope-name"><span class="muted">{{ t('playlists.collection') }}</span>&ngsp;<strong>{{ playlistName() }}</strong><span class="small muted">{{ t('playlists.scopeHint') }}</span></span>
          <button st-button size="sm" variant="ghost" type="button" (click)="patch({ playlist: null })">{{ t('playlists.leave') }}</button>
        </div>
      }

      @if (panelOpen()) {
        <section id="s-filters" class="card stack" [attr.aria-label]="t('sessions.filters')">
          <div class="fields">
            <st-select [options]="countryChoices()" [value]="f().country ?? ''" (valueChange)="patch({ country: $event || null })" [label]="t('sessions.f.country')" />
            <st-select [options]="facetChoices('browsers', 'browser')" [value]="f().browser ?? ''" (valueChange)="patch({ browser: $event || null })" [label]="t('sessions.f.browser')" />
            <st-select [options]="facetChoices('systems', 'os')" [value]="f().os ?? ''" (valueChange)="patch({ os: $event || null })" [label]="t('sessions.f.os')" />
            <st-select [options]="facetChoices('platforms', 'platform')" [value]="f().platform ?? ''" (valueChange)="patch({ platform: $event || null })" [label]="t('sessions.f.platform')" />
            <st-select [options]="eventChoices()" [value]="f().event ?? ''" (valueChange)="patch({ event: $event || null })" [label]="t('sessions.f.event')" />
            <st-select [options]="flagChoices()" [value]="f().flag ?? ''" (valueChange)="patch({ flag: $event || null })" [label]="t('sessions.f.flag')" />
            <st-select [options]="durationChoices()" [value]="durationValue()" (valueChange)="patch(durationPatch($event))" [label]="t('sessions.f.duration')" />
          </div>
          <div class="chips" role="group" [attr.aria-label]="t('sessions.signals')">
            @for (k of panelTri; track k) {
              <button class="chip" type="button" [attr.aria-pressed]="f()[k] !== null" (click)="cycle(k)">{{ triLabel(k) }}</button>
            }
          </div>
          <details class="more" [open]="textActive()">
            <summary>{{ t('sessions.moreCriteria') }}@if (textActive()) { <st-badge tone="primary">{{ textActive() }}</st-badge> }</summary>
            <div class="fields">
              @for (k of textFields(); track k) {
                <st-autocomplete [label]="t('sessions.f.' + k)" [value]="f()[k] ?? ''" [options]="suggestions()[k]" (change)="commit(k, $event)" />
              }
            </div>
          </details>
          <div class="row"><button st-button variant="ghost" size="sm" type="button" [disabled]="!count()" (click)="reset()">{{ t('sessions.reset') }}</button></div>
        </section>
      }

      @if (list.error()) {
        <st-load-error (retry)="list.reload()" />
      } @else {
        @if (!(phone() && rows().length)) {
        <st-table [columns]="columns()" [rows]="rows()" [loading]="!list.hasValue()" [clickable]="true" [caption]="t('nav.sessions')"
          [emptyTitle]="f().live && count() === 1 ? t('sessions.live.none') : count() ? t('sessions.noMatch') : f().playlist ? t('playlists.emptyCollection') : received() ? t('sessions.empty') : t('events.empty')" [emptyHelp]="'replays'"
          [emptyText]="f().live && count() === 1 ? t('sessions.live.noneHint') : count() ? '' : f().playlist ? t('playlists.collectionHint') : received() ? t(byCohort() ? 'sessions.emptyCohort' : 'sessions.emptyCause') : t('events.emptyText')" (rowClick)="open($event)">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('user') {
                <span class="nw">
                  @if (row.viewed === false) { <span class="unseen" [title]="t('sessions.unviewed')"><span class="sr-only">{{ t('sessions.unviewed') }}</span></span> }
                  <span class="user" [title]="row.distinctId ?? t('sessions.userHidden')">{{ visitorName(t, row.distinctId) }}</span>
                </span>
              }
              @case ('device') { <span class="nw">{{ row.device }}</span> }
              @case ('frustration') {
                @if (row.tone) { <st-badge [tone]="row.tone" [attr.title]="row.frustrationTitle">{{ row.frustrationScore }}</st-badge> } @else { <span class="muted">{{ row.frustrationScore ?? 0 }}</span> }
              }
              @case ('actions') {
                <button st-button size="sm" variant="ghost" type="button" (click)="$event.stopPropagation(); removeFromCollection(row.id)" (keydown)="$event.stopPropagation()">{{ t('playlists.remove') }}</button>
              }
              @case ('errorCount') { @if (row.errorCount) { <st-badge tone="danger">{{ row.errorCount }}</st-badge> } @else { 0 } }
              @case ('replay') { @if (row.live) { <st-badge tone="success" [attr.title]="t('sessions.live.badgeTitle')">{{ t('sessions.live.badge') }}</st-badge> } @else if (row.hasReplay) { <st-badge tone="primary">{{ t('sessions.replay') }}</st-badge> } }
              @case ('page') { <span class="page-cell" [title]="row.entryUrl">{{ row.page }}</span> }
              @case ('startedAt') { <span class="nw" [title]="row.startedExact">{{ row.startedAt }}</span> }
              @default { {{ row[col.key] }} }
            }
          </ng-template>
          @if (count()) { <button empty-action st-button variant="secondary" type="button" (click)="reset()">{{ t('sessions.reset') }}</button> }
          @if (!count() && received()) { <button empty-action st-button variant="primary" type="button" (click)="global.set(wide)">{{ t('observe.widen') }}</button> }
          @if (!count() && received() && !byCohort()) { <a empty-action st-button routerLink="/settings/consent" [queryParams]="global.params()">{{ t('nav.consent') }}</a> }
          @if (!count() && received() === false) { <a empty-action st-button variant="primary" routerLink="/settings/install" [queryParams]="global.params()">{{ t('overview.install') }}</a> }
        </st-table>
        } @else {
        <!-- Phones: the same sessions as stacked rows (who and when, then duration, country and device; a marker and the play button on the right).
             Rendered instead of the table only when there are rows, so the table keeps its loading and empty states. -->
          <ul class="m-list" [attr.aria-label]="t('nav.sessions')">
            @for (row of rows(); track row.id) {
              <li>
                <button type="button" class="m-row" (click)="open(row)" [title]="row.startedExact">
                  <span class="m-main">
                    <span class="m-top">
                      @if (row.viewed === false) { <span class="unseen"><span class="sr-only">{{ t('sessions.unviewed') }}</span></span> }
                      <span class="m-user">{{ visitorName(t, row.distinctId) }}</span>@if (row.live) { <st-badge tone="success">{{ t('sessions.live.badge') }}</st-badge> }<span class="m-time">{{ row.startedAt }}</span>
                    </span>
                    <!-- line 2: the facts, then the marker pushed right, so the time on line 1 always ends at the same place -->
                    <span class="m-line2">
                      <span class="m-meta num">{{ row.where }}</span>
                      @if (row.errorCount) { <span class="mk err"><i aria-hidden="true"></i>{{ row.errorCount === 1 ? t('sessions.m.error1') : t('sessions.m.errors', { n: row.errorCount }) }}</span> }
                      @else if (row.tone) { <span class="mk" [title]="row.frustrationTitle"><i aria-hidden="true"></i>{{ t('sessions.m.frustrated') }}</span> }
                    </span>
                  </span>
                  <span class="play" [class.off]="!row.hasReplay">
                    @if (row.hasReplay) { <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 1.8v8.4L10 6z" fill="currentColor" /></svg><span class="sr-only">{{ t('sessions.replay') }}</span> }
                  </span>
                </button>
                @if (f().playlist && ws.canWrite()) {
                  <button st-button size="sm" variant="ghost" type="button" (click)="removeFromCollection(row.id)">{{ t('playlists.remove') }}</button>
                }
              </li>
            }
          </ul>
        }
        <nav class="row pager" [attr.aria-label]="t('sessions.pagination')">
          <button st-button size="sm" type="button" (click)="prev()" [disabled]="index() === 0">{{ t('sessions.prev') }}</button>
          <span class="muted small num">{{ t('sessions.pageN', { n: index() + 1 }) }}</span>
          <button st-button size="sm" type="button" (click)="next()" [disabled]="!valueOf(list)?.nextCursor || list.isLoading()">{{ t('sessions.next') }}</button>
        </nav>
      }
    </div>}</st-project-gate>

    <st-sheet [(open)]="saveOpen" [title]="t('playlists.saveFilters')">
      <form class="stack" (submit)="saveFilters($event)">
        <p class="small muted">{{ t('playlists.saveHint') }}</p>
        <st-input [label]="t('playlists.name')" [(value)]="saveName" [required]="true" [maxlength]="nameMax" />
      </form>
      <ng-container sheet-actions>
        <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!saveName().trim()" (click)="saveFilters()">{{ t('playlists.save') }}</button>
      </ng-container>
    </st-sheet>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .grow { flex: 1; }
    /* Phone list (below 640px), the pattern of the overview's latest sessions: two lines, a marker, a round play button. */
    .m-list { display: grid; list-style: none; margin: 0 calc(var(--sp-3) * -1); padding: 0; gap: 2px; }
    .m-list li { display: flex; align-items: center; gap: var(--sp-1); min-width: 0; }
    .m-row { display: flex; align-items: center; gap: var(--sp-3); flex: 1 1 auto; min-width: 0; min-height: 64px; padding: var(--sp-2) 10px var(--sp-2) var(--sp-3);
      border: 0; border-radius: 14px; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; transition: background-color var(--dur-fast) var(--ease); }
    .m-row:hover { background: var(--hover); } .m-row:focus-visible { outline-offset: -2px; }
    .m-main { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 0; }
    .m-top { display: flex; align-items: baseline; gap: var(--sp-2); min-width: 0; }
    .m-top .unseen { align-self: center; margin-right: 0; }
    .m-user { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .m-time { flex: none; margin-left: auto; font-size: var(--fs-13); color: var(--text-2); white-space: nowrap; }
    .m-line2 { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; } .m-line2 .mk { margin-left: auto; }
    .m-meta { min-width: 0; font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mk { flex: none; display: inline-flex; align-items: center; gap: 6px; font-size: var(--fs-12); letter-spacing: var(--track-12); font-weight: 600; color: var(--text-2); white-space: nowrap; }
    .mk i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 2.5px solid currentColor; }
    .mk.err { color: var(--text); } .mk.err i { width: 8px; height: 8px; border: 0; background: var(--danger); }
    .play { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--surface-2); color: var(--text); }
    .play.off { background: none; }
    @media (forced-colors: active) { .mk.err i { background: CanvasText; } }
    .fields { display: grid; gap: var(--sp-3) var(--sp-4); grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); }
    @media (max-width: 480px) { .fields { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .more summary { cursor: pointer; display: flex; align-items: center; gap: var(--sp-2); min-height: var(--hit); font-weight: 560; color: var(--text-2); }
    .more[open] summary { margin-bottom: var(--sp-2); }
    .user { display: inline-block; max-width: 26ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    .page-cell { display: inline-block; max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    .nw { white-space: nowrap; }
    .pager { justify-content: flex-end; }
    .scope-name { flex: 1 1 240px; min-width: 0; overflow-wrap: anywhere; } .scope-name .small { display: block; }
    .scope { justify-content: space-between; padding: var(--sp-2) var(--sp-4); }
    .unseen { flex: none; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--primary); margin-right: var(--sp-2); vertical-align: middle; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  `,
})
export class SessionsPage {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  protected readonly visitorName = visitorName;
  private readonly i18n = inject(I18n);
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly global = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly toasts = inject(Toasts);
  private readonly queue = inject(ReplayQueue);
  /** Phone width (640px and below): the list replaces the table, whose columns cannot fit. Follows rotation and resizing. */
  protected readonly phone = signal(typeof matchMedia === 'function' && matchMedia(PHONE_QUERY).matches);

  /** The user filter matches personal data: hidden from a custom role without view_personal_data (the API refuses it). */
  protected readonly textFields = computed(() => (this.ws.can('view_personal_data') ? TEXT_FIELDS : TEXT_FIELDS.filter((k) => k !== 'distinctId')));
  /** No "Live" chip for a project that records no replay or switched the live view off (unless a link asks for it: it must be possible to clear). */
  protected readonly topTri = computed<TriKey[]>(() => {
    const r = this.ws.project()?.settings?.replay;
    return [...((r?.enabled === false || r?.live === false) && !this.f().live ? [] : ['live' as const]), 'frustrated', 'viewed'];
  });
  protected readonly panelTri = PANEL_TRI;
  protected readonly durationPatch = durationPatch;
  private readonly urlFilters = toSignal(this.route.queryParams.pipe(map(parseSessionFilters)), { initialValue: parseSessionFilters({}) });
  /** A user filter left in an old link is dropped for a role that may not see personal data (the API would refuse the list). */
  protected readonly f = computed(() => { const f = this.urlFilters(); return f.distinctId !== null && !this.ws.can('view_personal_data') ? { ...f, distinctId: null } : f; });
  protected readonly count = computed(() => activeCount(this.f()));
  protected readonly filterIcon = ListFilter;
  /** Advanced-filters panel: open on its own while filters apply (the "Live" chip alone does not count: it is outside), until the user toggles it. */
  protected readonly panel = signal<boolean | null>(null);
  protected readonly panelOpen = computed(() => this.panel() ?? this.count() > (this.f().live ? 1 : 0));

  /**
   * Cursor stack: cursors[index] is the cursor of the page on screen. Tied to the filters (`scope`) it was built for: the moment they change
   * the pager reads as page one, in the same pass, so the query never leaves with the old cursor and the new filters (the server answers
   * 400 "Invalid cursor"). The effect below only forgets the stack, so that coming back to earlier filters does not revive an old page.
   */
  private readonly scope = computed(() => JSON.stringify([this.f(), this.global.value()]));
  private readonly pager = signal<ListPager>(this.returning() ?? { scope: '', cursors: [null], index: 0 });
  private readonly page = computed(() => { const p = this.pager(), scope = this.scope(); return p.scope === scope ? p : { scope, cursors: [null], index: 0 }; });
  protected readonly index = computed(() => this.page().index);
  /** A string, compared by value: a pager that is reset to page one again does not restart the request. */
  private readonly cursor = computed(() => this.page().cursors[this.page().index]);

  /** Time zone the days of the period are cut in. */
  private readonly tz = computed(() => this.ws.project()?.timezone);
  /** Window of the first page, kept for the next ones: it is taken from the clock only when the filters change, not on each page (the cursor would slide under it). */
  private readonly bounds = computed(() => { this.scope(); return rangeBounds(this.global.value(), new Date(), this.tz()); });

  protected readonly list = resource({
    params: () => {
      const g = this.global.value();
      return g.project && this.ws.can('view_replays') ? { project: g.project, q: toSessionQuery(this.f(), g, this.bounds(), this.cursor()) } : undefined;
    },
    // The query is kept with its page: the replay queue pages on with the same bounds as the cursor it got.
    loader: async ({ params }): Promise<ListPage> => {
      const kept = this.kept?.query === params.q ? this.kept : null; // same query: a refresh, not other filters
      this.kept = null;
      try { return { ...(await this.api.sessions(params.project, params.q)), query: params.q }; } catch (e) { if (kept) return kept; throw e; }
    },
  });
  /** The shared cohort filter is the likely cause of an empty list, before the consent banner or the sampling. */
  protected readonly byCohort = computed(() => !!this.global.value().cohort || !!this.global.value().notCohort);
  /** The page on screen during a refresh nobody asked for: it stays when that refresh fails. */
  private kept: ListPage | null = null;
  /** Visits happening now change by themselves: while some are listed (or asked for), the page on screen is read again from time to time. */
  private readonly follows = computed(() => !!this.f().live || this.rows().some((r) => r.live));
  private refreshLive(): void { if (document.hidden || this.list.isLoading() || !this.list.hasValue()) return; this.kept = valueOf(this.list) ?? null; this.list.reload(); }
  /** Asked for an empty list without filters; not for an empty collection, which says nothing about the project. */
  protected readonly received = everReceived(() => !this.count() && !this.f().playlist && valueOf(this.list)?.items.length === 0);
  protected readonly wide = WIDE_FILTERS;

  constructor() {
    if (typeof matchMedia === 'function') {
      const mq = matchMedia(PHONE_QUERY), on = () => this.phone.set(mq.matches);
      mq.addEventListener('change', on);
      inject(DestroyRef).onDestroy(() => mq.removeEventListener('change', on));
    }
    effect((onCleanup) => { if (this.follows()) { const id = setInterval(() => this.refreshLive(), LIVE_REFRESH_MS); onCleanup(() => clearInterval(id)); } });
    effect(() => { const s = this.scope(); untracked(() => { if (!['', s].includes(this.pager().scope)) this.pager.set({ scope: '', cursors: [null], index: 0 }); }); });
  }

  protected readonly sortOptions = computed(() => SORTS.map((v) => ({ value: v, label: this.t('sessions.sort.' + v) })));
  protected readonly orderOptions = computed(() => ['desc', 'asc'].map((v) => ({ value: v, label: this.t('sessions.order.' + v) })));

  // ---- filter panel: choices come from the data (loaded when the panel opens), the current value is always kept ----
  private readonly flagsApi = inject(FlagsApi);
  private readonly facets = resource({
    params: () => {
      const g = this.global.value();
      return this.panelOpen() && g.project && this.ws.can('view_replays') ? { project: g.project, bounds: rangeBounds(g, new Date(), this.tz()), env: g.env, version: g.version } : undefined;
    },
    loader: async ({ params: { project, bounds, env, version } }) => {
      // Property values are personal data: without view_personal_data (custom role) the filters offer no suggestions.
      const values = (key: string, event: string) => !this.ws.can('view_personal_data') ? Promise.resolve([] as string[]) : this.api.propValues(project, key, event).then((r) => r.map((x) => x.value)).catch(() => [] as string[]);
      const [web, events, flags, screens, devices, errors, selectors] = await Promise.all([
        this.api.web(project, ObserveApi.filters(bounds, env, version), 'day').catch(() => null),
        this.api.eventNames(project).catch(() => []),
        firstValueFrom(this.flagsApi.list(project, {})).catch(() => []),
        values('screen', '$screen'), values('device_model', '$pageview'), values('message', '$error'), values('selector', '$autocapture'),
      ]);
      return { web, events, flags, screens, devices, errors, selectors };
    },
  });
  private readonly all = computed<Option>(() => ({ value: '', label: this.t('sessions.all') }));
  protected readonly countryChoices = computed(() => {
    const cur = this.f().country;
    return [this.all(), ...withCurrent(countryOptions(this.i18n.lang()), cur, cur?.split(',').map((c) => countryName(c, this.i18n.lang())).join(', '))];
  });
  protected facetChoices(dim: 'browsers' | 'systems' | 'platforms', key: 'browser' | 'os' | 'platform'): Option[] {
    const seen = valueOf(this.facets)?.web?.[dim] ?? [];
    return [this.all(), ...withCurrent(seen.map((r) => ({ value: r.value, label: r.value })), this.f()[key])];
  }
  protected readonly eventChoices = computed(() => [this.all(), ...withCurrent((valueOf(this.facets)?.events ?? []).map((e) => ({ value: e.name, label: e.name })), this.f().event)]);
  protected readonly flagChoices = computed(() => [this.all(), ...withCurrent(flagFilterOptions(valueOf(this.facets)?.flags ?? [], this.t('sessions.flagOn'), this.t('sessions.flagOff')), this.f().flag)]);
  /** Suggestions of the open-ended fields: the project's own values (top ones). Typing anything else still works. */
  protected readonly suggestions = computed<Record<TextKey, string[]>>(() => {
    const d = valueOf(this.facets), users = [...new Set((valueOf(this.list)?.items ?? []).flatMap((s) => (s.distinctId === null ? [] : [s.distinctId])))];
    const out = Object.fromEntries(TEXT_KEYS.map((k) => [k, [] as string[]])) as Record<TextKey, string[]>;
    out.url = [...new Set([...(d?.web?.pages.map((p) => p.value) ?? []), ...(d?.screens ?? [])])];
    out.distinctId = users; out.device = d?.devices ?? []; out.errorText = d?.errors ?? []; out.clickedSelector = d?.selectors ?? [];
    return out;
  });
  protected readonly durationValue = computed(() => durationKey(this.f()));
  protected readonly durationChoices = computed(() => {
    const f = this.f(), k = this.durationValue();
    return [this.all(), ...DURATION_KEYS.map((d) => ({ value: d, label: this.t('sessions.dur.' + d) })),
      ...(k === 'custom' ? [{ value: 'custom', label: this.t('sessions.dur.custom', { min: f.durMin ?? '0', max: f.durMax ?? '∞' }) }] : [])];
  });
  protected readonly textActive = computed(() => TEXT_FIELDS.filter((k) => this.f()[k] !== null).length);

  /** Yes/no chip: the label shows the state it is in (the first click on "Viewed" means "Not viewed"). */
  protected triLabel(k: TriKey): string { const v = this.f()[k]; return this.t(`sessions.tri.${k}.${v ?? (k === 'viewed' ? 'false' : 'true')}`); }
  protected cycle(k: TriKey): void { this.patch({ [k]: nextTri(k, this.f()[k]) } as Partial<SessionFilters>); }
  /** A text criterion is applied when the field is left or Enter is pressed (the native change event). */
  protected commit(k: TextKey, e: Event): void { this.patch({ [k]: ((e.target as HTMLInputElement).value ?? '').trim() || null } as Partial<SessionFilters>); }

  protected readonly columns = computed<Column[]>(() => [
    { key: 'startedAt', label: this.t('sessions.col.started') }, { key: 'user', label: this.t('sessions.col.user') }, { key: 'duration', label: this.t('sessions.col.duration'), num: true },
    // A server without a location file knows no country: no empty column then.
    ...(this.rows().some((r) => r.country && r.country !== '-') ? [{ key: 'country', label: this.t('sessions.col.country') }] : []), { key: 'device', label: this.t('sessions.col.device') }, { key: 'page', label: this.t('sessions.col.page') },
    { key: 'errorCount', label: this.t('sessions.col.errors'), num: true }, { key: 'frustration', label: this.t('sessions.col.frustration'), num: true }, { key: 'replay', label: '' },
    ...(this.f().playlist && this.ws.canWrite() ? [{ key: 'actions', label: '' }] : []),
  ]);
  protected readonly rows = computed(() => (valueOf(this.list)?.items ?? []).map((s: SessionRow) => ({
    ...s, where: [fmtDuration(s.durationMs), s.country ? countryName(s.country, this.i18n.lang()) : '', [s.platform, s.os].filter(Boolean).join(' / ')].filter(Boolean).join(' · '), startedAt: this.i18n.recent(s.startedAt), startedExact: this.i18n.date(s.startedAt), duration: fmtDuration(s.durationMs), country: countryName(s.country, this.i18n.lang()),
    device: [s.platform, s.os].filter(Boolean).join(' / ') || '-', page: pageLabel(this.t, s.entryUrl), tone: frustrationTone(s.frustrationScore),
    frustrationTitle: this.t('sessions.frustrationDetail', { rage: s.rageClicks ?? 0, dead: s.deadClicks ?? 0, ec: s.errorClicks ?? 0, errors: s.errorCount }),
  })));

  /** Collections, to name the one scoping the list. */
  private readonly playlists = resource({
    params: () => { const p = this.global.value().project; return p && this.f().playlist && this.ws.can('view_replays') ? { p } : undefined; },
    loader: ({ params }) => this.api.playlists(params.p),
  });
  /** Ellipsis only while loading: a failed load (or an unknown id) says the name is unavailable, the exit link stays. */
  protected readonly playlistName = computed(() => {
    if (this.playlists.isLoading()) return '…';
    return valueOf(this.playlists)?.find((x) => x.id === this.f().playlist)?.name ?? this.t('playlists.nameUnavailable');
  });

  protected readonly saveOpen = signal(false);
  protected readonly saveName = signal('');
  protected readonly nameMax = PLAYLIST_NAME_MAX;
  protected readonly busy = signal(false);

  protected async saveFilters(e?: Event): Promise<void> {
    e?.preventDefault();
    const p = this.global.value().project, name = this.saveName().trim();
    if (!p || !name || this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.createPlaylist(p, { name, kind: 'filters', filters: savedFilterParams(this.f()) });
      this.toasts.show(this.t('playlists.saved'), 'success');
      this.saveOpen.set(false); this.saveName.set('');
    } catch (err) { this.fail(err); } finally { this.busy.set(false); }
  }

  protected async removeFromCollection(id: string): Promise<void> {
    const p = this.global.value().project, pl = this.f().playlist;
    if (!p || !pl) return;
    try { await this.api.removeFromPlaylist(p, pl, id); this.list.reload(); } catch (err) { this.fail(err); }
  }

  private fail(e: unknown): void { this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : 'observe.saveFailed'), 'error'); }

  private go(q: Record<string, unknown>): void { void this.router.navigate([], { queryParams: q, queryParamsHandling: 'merge' }); }
  protected patch(p: Partial<SessionFilters>): void { this.go(serializeSessionFilters(p)); }
  protected reset(): void { this.go(serializeSessionFilters(Object.fromEntries([...TEXT_KEYS, ...TRI_KEYS].map((k) => [k, null])))); }

  /** The page a session was opened from, when coming straight back from it (any other way in starts at page one). */
  private returning(): ListPager | null {
    const nav = this.router.currentNavigation() ?? this.router.lastSuccessfulNavigation();
    return /^\/sessions\/./.test(nav?.previousNavigation?.finalUrl?.toString() ?? '') ? listPager() : null;
  }

  protected next(): void {
    const c = valueOf(this.list)?.nextCursor, p = this.page();
    if (c) this.pager.set({ scope: p.scope, cursors: [...p.cursors.slice(0, p.index + 1), c], index: p.index + 1 });
  }
  protected prev(): void { const p = this.page(); this.pager.set({ ...p, index: Math.max(0, p.index - 1) }); }
  protected open(row: { id: string }): void {
    const g = this.global.value(), page = valueOf(this.list);
    if (g.project && page) {
      // The player chains to the next session of this list (or collection) when autoplay is on.
      this.queue.set({ project: g.project, ids: page.items.map((i) => i.id), query: { ...page.query, cursor: undefined }, nextCursor: page.nextCursor, playlist: this.f().playlist });
    }
    if (g.project) { listReturn.set({ project: g.project, url: this.router.url }); listPager.set(this.page()); }
    void this.router.navigate(['/sessions', row.id], { queryParams: this.global.params(), state: QUEUE_NAV_STATE });
  }
}
