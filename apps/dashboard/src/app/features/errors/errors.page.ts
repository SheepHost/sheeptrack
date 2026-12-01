import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { Bounds, Issue, ObserveApi, rangeBounds } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, Input, Select, Table } from '../../ui';
import { LoadError } from '../observe/load-error';
import { ISSUE_SORTS, STATUS_FILTERS, StatusFilter, parseIssueParams, toIssuesQuery } from './errors.logic';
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
      <st-table [columns]="columns()" [rows]="rows()" [loading]="loading() && !rows().length" [clickable]="true" [caption]="t('nav.errors')"
        [emptyTitle]="status() === 'active' && !q() ? t('errors.empty') : t('errors.noMatch')" [emptyHelp]="'erreurs-et-sourcemaps'" [emptyText]="status() === 'active' && !q() ? t('errors.emptyText') : ''" (rowClick)="open($event)">
        <ng-template #stCell let-row let-col="col">
          @switch (col.key) {
            @case ('title') { <strong class="title" [title]="row.title">{{ row.title }}</strong> }
            @case ('status') { <st-badge [tone]="tone(row.status)">{{ t('errors.s.' + row.status) }}</st-badge> }
            @case ('versions') { <span class="vers">@for (v of row.versionList; track v) { <st-badge>{{ v }}</st-badge> }</span> }
            @case ('firstSeen') { <span class="nw">{{ row.firstSeen }}</span> }
            @case ('lastSeen') { <span class="nw">{{ row.lastSeen }}</span> }
            @case ('replay') {
              @if (row.replay; as r) {
                <a st-button size="sm" variant="ghost" class="nw" routerLink="/sessions/{{ r.sessionId }}" [queryParams]="replayParams(r.ts)" (click)="$event.stopPropagation()" (keydown.enter)="$event.stopPropagation()">{{ t('errors.watch') }}</a>
              }
            }
            @default { {{ row[col.key] }} }
          }
        </ng-template>
      </st-table>
      @if (next()) { <div class="row"><button st-button type="button" (click)="load(false)" [loading]="loading()">{{ t('share.more') }}</button></div> }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .filters { align-items: end; } .search { min-width: min(100%, 240px); }
    .title { display: inline-block; max-width: 34ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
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
  private readonly global = inject(GlobalFilters);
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
  /** Window of the first page, reused by the next ones (see EventsPage). */
  private bounds: Bounds | null = null;
  /** The last failed call: "Retry" repeats it, so the pages already loaded stay. */
  private failedReset = true;

  constructor() {
    effect(() => { const p = this.params(); this.global.value(); untracked(() => { this.draft.set(p.q ?? ''); void this.load(true); }); });
  }

  protected async load(reset: boolean): Promise<void> {
    const g = this.global.value(); if (!g.project) return;
    const gen = reset ? ++this.gen : this.gen;
    this.loading.set(true); this.error.set(false);
    if (reset) { this.data.set([]); this.next.set(null); this.bounds = rangeBounds(g); }
    try {
      const r = await this.api.issues(g.project, toIssuesQuery(this.params(), g, this.bounds ??= rangeBounds(g), reset ? null : this.next()));
      if (gen !== this.gen) return;
      // De-duplicated by id: the list is ordered by last occurrence, so an issue that fired between two pages can come back on the next one.
      this.data.update((d) => { const seen = new Set(d.map((x) => x.id)); return [...d, ...r.items.filter((x) => !seen.has(x.id))]; }); this.next.set(r.nextCursor);
    } catch { if (gen === this.gen) { this.error.set(true); this.failedReset = reset; } } finally { if (gen === this.gen) this.loading.set(false); }
  }
  protected retry(): void { void this.load(this.failedReset); }

  protected readonly columns = computed<Column<{ versionList: string[] }>[]>(() => [
    { key: 'title', label: this.t('errors.col.issue') }, { key: 'status', label: this.t('errors.status') }, { key: 'count', label: this.t('errors.col.count'), num: true },
    { key: 'firstSeen', label: this.t('errors.col.first') }, { key: 'lastSeen', label: this.t('errors.col.last') }, { key: 'versions', label: this.t('errors.col.versions'), value: (r) => r.versionList.join(' ') },
    { key: 'replay', label: this.t('errors.col.replay') },
  ]);
  protected readonly rows = computed(() => this.data().map((i) => ({
    id: i.id, title: i.title, status: i.status, count: this.i18n.number(Number(i.count)), firstSeen: this.i18n.date(i.firstSeen), lastSeen: this.i18n.date(i.lastSeen), versionList: i.versions.slice(-3),
    replay: i.replay ?? null,
  })));
  /** Opens the replay at the moment of the error (`at` = event timestamp, the player starts a little before). */
  protected replayParams = (ts: string) => ({ ...this.global.params(), at: ts });

  protected set(p: Record<string, string | null>): void { void this.router.navigate([], { queryParams: p, queryParamsHandling: 'merge' }); }
  protected search(e: Event): void { e.preventDefault(); this.set({ q: this.draft().trim() || null }); }
  protected open(row: { id: string }): void { void this.router.navigate(['/errors', row.id], { queryParams: this.global.params() }); }
}
