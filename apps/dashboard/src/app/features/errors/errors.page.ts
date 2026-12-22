import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { Bounds, Issue, ObserveApi, rangeBounds } from '../../core/api-observe';
import { Workspace } from '../../core/workspace';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, Input, Select, Table } from '../../ui';
import { LoadError } from '../observe/load-error';
import { ISSUE_SORTS, STATUS_FILTERS, StatusFilter, parseIssueParams, seenSentence, toIssuesQuery } from './errors.logic';
import { everReceived } from '../observe/ever-received';
import { ProjectGate } from '../observe/project-gate';
import { HelpLink } from '../help/help-link';

export const statusTone = (s: string) => (s === 'open' ? 'danger' : s === 'regressed' ? 'warning' : s === 'resolved' ? 'success' : 'neutral') as 'danger' | 'warning' | 'success' | 'neutral';

/** Issues: errors grouped by fingerprint (FR-DBG-02). The version filter is the global one. */
@Component({
  selector: 'st-errors-page',
  imports: [HelpLink, ProjectGate, Badge, Button, Input, LoadError, RouterLink, Select, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head"><h1>{{ t('nav.errors') }}</h1><st-help-link view="errors" /></div>
      <div class="row filters">
        <st-select [options]="statusOptions()" [value]="status()" (valueChange)="set({ status: $event })" [label]="t('errors.status')" />
        <st-select [options]="sortOptions()" [value]="sort()" (valueChange)="set({ sort: $event })" [label]="t('sessions.sort')" />
        <form class="search" (submit)="search($event)"><st-input type="search" [label]="t('errors.search')" [(value)]="draft" /></form>
      </div>
      @if (error()) { <st-load-error (retry)="retry()" /> }
      @if (!error() || rows().length) {
      <st-table [columns]="columns()" [rows]="rows()" [loading]="loading() && !rows().length" [clickable]="true" [caption]="t('nav.errors')" [stack]="true"
        [emptyTitle]="received() === false ? t('events.empty') : plain() ? t('errors.empty') : t('errors.noMatch')" [emptyHelp]="'erreurs-et-sourcemaps'" [emptyText]="received() === false ? t('events.emptyText') : plain() ? t('errors.emptyText') : ''" (rowClick)="open($event)">
        @if (received() === false) { <a empty-action st-button variant="primary" routerLink="/settings/install" [queryParams]="global.params()">{{ t('overview.install') }}</a> }
        <ng-template #stCell let-row let-col="col">
          @switch (col.key) {
            @case ('title') {
              <span class="what">
                <strong class="title" [title]="row.title">{{ row.title }}</strong>
                @if (row.seenText) { <span class="seen small">{{ row.seenText }}</span> }
                @if (row.page) { <span class="where small muted">{{ row.page }}</span> }
              </span>
            }
            @case ('status') { <st-badge [tone]="tone(row.status)">{{ t('errors.s.' + row.status) }}</st-badge> }
            @case ('versions') { @if (row.versionList.length) { <span class="vers">@for (v of row.versionList; track v) { <st-badge>{{ v }}</st-badge> }</span> } }
            @case ('firstSeen') { <span class="nw">{{ row.firstSeen }}</span> }
            @case ('lastSeen') { <span class="nw">{{ row.lastSeen }}</span> }
            @case ('replay') {
              @if (row.replay; as r) {
                <!-- a round play button (32px, 44px on touch): it never pushes the table wider than its card -->
                <a class="play" routerLink="/sessions/{{ r.sessionId }}" [queryParams]="replayParams(r.ts)" [attr.aria-label]="t('errors.watch')" [title]="t('errors.watch')"
                  (click)="$event.stopPropagation()" (keydown.enter)="$event.stopPropagation()"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 1.8v8.4L10 6z" fill="currentColor" /></svg></a>
              }
            }
            @default { {{ row[col.key] }} }
          }
        </ng-template>
      </st-table>
      }
      @if (next()) { <div class="row"><button st-button type="button" (click)="load(false)" [loading]="loading()">{{ t('share.more') }}</button></div> }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .filters { align-items: end; } .search { flex: 1 1 240px; min-width: min(100%, 240px); }
    .title { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* the block sets the width of the column, the title is cut to it: a title sized on its own ran over the status next to it */
    .what { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; white-space: normal; min-width: 34ch; max-width: 46ch; }
    .seen { line-height: var(--lh-12); }
    .where { overflow-wrap: anywhere; }
    /* without the first sighting and the versions (see columns), the title takes what the other columns leave */
    @container st-table (max-width: 1000px) { .what { min-width: 24ch; max-width: max(34ch, 100cqw - 540px); } }
    /* stacked rows (phones): the title may take the whole line */
    @container st-table (max-width: 560px) { .what { min-width: 0; max-width: 100%; } }
    .play { display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--surface-2); color: var(--text); vertical-align: middle; transition: transform var(--dur-fast) var(--ease); }
    .play:hover { transform: scale(1.06); text-decoration: none; }
    @media (pointer: coarse) { .play { width: var(--hit); height: var(--hit); } }
    .nw { white-space: nowrap; }
    .vers { display: inline-flex; gap: var(--sp-1); flex-wrap: wrap; }
  `,
})
export class ErrorsPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly global = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  protected readonly tone = statusTone;

  private readonly params = toSignal(this.route.queryParams.pipe(map(parseIssueParams)), { initialValue: parseIssueParams({}) });
  protected readonly status = computed(() => this.params().status);
  protected readonly sort = computed(() => this.params().sort);
  protected readonly q = computed(() => this.params().q);
  protected readonly draft = signal('');
  protected readonly statusOptions = computed(() => (Object.keys(STATUS_FILTERS) as StatusFilter[]).map((v) => ({ value: v, label: this.t('errors.f.' + v) })));
  protected readonly sortOptions = computed(() => ISSUE_SORTS.map((v) => ({ value: v, label: this.t('errors.sort.' + v) })));

  private readonly data = signal<Issue[]>([]);
  protected readonly next = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  private gen = 0;
  /** Time zone the days of the period are cut in. */
  private readonly tz = computed(() => this.ws.project()?.timezone);
  private readonly ready = computed(() => !!this.ws.project());
  /** Window of the first page, reused by the next ones (see EventsPage). */
  private bounds: Bounds | null = null;
  /** The last failed call: "Retry" repeats it, so the pages already loaded stay. */
  private failedReset = true;

  /** The default list: active errors, no search. */
  protected readonly plain = computed(() => this.status() === 'active' && !this.q());
  /** "No active error" is only good news once the project sends something. */
  protected readonly received = everReceived(() => !this.loading() && !this.error() && !this.rows().length && this.plain());

  constructor() {
    effect(() => {
      const p = this.params(); this.global.value(); this.tz();
      if (!this.ready()) return; // the period needs the time zone of the project
      untracked(() => { this.draft.set(p.q ?? ''); void this.load(true); });
    });
  }

  protected async load(reset: boolean): Promise<void> {
    const g = this.global.value(); if (!g.project) return;
    const gen = reset ? ++this.gen : this.gen;
    this.loading.set(true); this.error.set(false);
    if (reset) { this.data.set([]); this.next.set(null); this.bounds = rangeBounds(g, new Date(), this.tz()); }
    try {
      const r = await this.api.issues(g.project, toIssuesQuery(this.params(), g, this.bounds ??= rangeBounds(g, new Date(), this.tz()), reset ? null : this.next()));
      if (gen !== this.gen) return;
      // De-duplicated by id: the list is ordered by last occurrence, so an issue that fired between two pages can come back on the next one.
      this.data.update((d) => { const seen = new Set(d.map((x) => x.id)); return [...d, ...r.items.filter((x) => !seen.has(x.id))]; }); this.next.set(r.nextCursor);
    } catch { if (gen === this.gen) { this.error.set(true); this.failedReset = reset; } } finally { if (gen === this.gen) this.loading.set(false); }
  }
  protected retry(): void { void this.load(this.failedReset); }

  protected readonly columns = computed<Column<{ versionList: string[] }>[]>(() => [
    { key: 'title', label: this.t('errors.col.issue') }, { key: 'status', label: this.t('errors.status') },
    { key: 'people', label: this.t('errors.col.people'), num: true }, { key: 'count', label: this.t('errors.col.count'), num: true },
    // next to the sidebar (1000px of table or less) the first sighting and the versions give way, so last seen and the replay stay in view
    { key: 'firstSeen', label: this.t('errors.col.first'), narrow: 'hide-md' }, { key: 'lastSeen', label: this.t('errors.col.last') },
    // no version sent (most websites): no empty column
    ...(this.rows().some((r) => r.versionList.length) ? [{ key: 'versions', label: this.t('errors.col.versions'), value: (r: { versionList: string[] }) => r.versionList.join(' '), narrow: 'hide-md' as const }] : []),
    { key: 'replay', label: this.t('errors.col.replay') },
  ]);
  protected readonly rows = computed(() => this.data().map((i) => ({
    id: i.id, title: i.title, status: i.status, count: this.i18n.number(Number(i.count)), firstSeen: this.i18n.date(i.firstSeen), lastSeen: this.i18n.date(i.lastSeen), versionList: i.versions.slice(-3),
    replay: i.replay ?? null, people: i.people === undefined ? '-' : this.i18n.number(i.people), seenText: i.seen ? this.sentence(i.seen) : '', page: this.pageLine(i),
  })));
  private sentence(s: NonNullable<Issue['seen']>): string { const x = seenSentence(s); return this.t(x.key, x.params); }
  private pageLine(i: Issue): string {
    const first = i.pages?.[0];
    if (!first) return '';
    const more = (i.pageCount ?? 1) - 1;
    return more > 0 ? this.t(more === 1 ? 'errors.onPage.one' : 'errors.onPage', { path: first.path, n: more }) : first.path;
  }
  /** Opens the replay at the moment of the error (`at` = event timestamp, the player starts a little before). */
  protected replayParams = (ts: string) => ({ ...this.global.params(), at: ts });

  protected set(p: Record<string, string | null>): void { void this.router.navigate([], { queryParams: p, queryParamsHandling: 'merge' }); }
  protected search(e: Event): void { e.preventDefault(); this.set({ q: this.draft().trim() || null }); }
  protected open(row: { id: string }): void { void this.router.navigate(['/errors', row.id], { queryParams: this.global.params() }); }
}
