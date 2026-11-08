import { ChangeDetectionStrategy, Component, computed, effect, inject, resource, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { ObserveApi, SessionRow, rangeBounds } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, Input, Select, Table } from '../../ui';
import { countryName, fmtDuration, shortUrl, valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { SessionFilters, TEXT_KEYS, TRI_KEYS, TextKey, TriKey, activeCount, parseSessionFilters, serializeSessionFilters, toSessionQuery } from './sessions.logic';
import { ProjectGate } from '../observe/project-gate';
import { WIDE_FILTERS, everReceived } from '../observe/ever-received';
import { HelpLink } from '../help/help-link';

const TEXT_FIELDS: TextKey[] = ['url', 'event', 'distinctId', 'errorText', 'country', 'browser', 'device', 'os', 'platform', 'flag', 'clickedSelector', 'durMin', 'durMax'];

/** Session list (FR-RPW-07): filters and sort live in the URL, cursor pagination with Previous / Next. */
@Component({
  selector: 'st-sessions-page',
  imports: [HelpLink, ProjectGate, Badge, Button, Input, LoadError, RouterLink, Select, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('nav.sessions') }}</h1><st-help-link view="sessions" />
        <div class="row">
          <st-select [options]="sortOptions()" [value]="f().sort" (valueChange)="patch({ sort: $any($event) })" [label]="t('sessions.sort')" [hideLabel]="true" />
          <st-select [options]="orderOptions()" [value]="f().order" (valueChange)="patch({ order: $any($event) })" [label]="t('sessions.order')" [hideLabel]="true" />
        </div>
      </div>

      <details class="card filters" [open]="count() > 0">
        <summary>{{ t('sessions.filters') }}@if (count()) { <st-badge tone="primary">{{ count() }}</st-badge> }</summary>
        <form class="stack" (submit)="apply($event)">
          <div class="fields">
            @for (k of textFields; track k) {
              <st-input [label]="t('sessions.f.' + k)" [value]="draft()[k] ?? ''" (valueChange)="setDraft(k, $event)" [inputmode]="k.startsWith('dur') ? 'numeric' : ''" />
            }
            @for (k of triFields; track k) {
              <st-select [options]="triOptions()" [value]="draft()[k] ?? ''" (valueChange)="setDraft(k, $event)" [label]="t('sessions.f.' + k)" />
            }
          </div>
          <div class="row">
            <button st-button variant="primary" type="submit">{{ t('sessions.apply') }}</button>
            <button st-button variant="ghost" type="button" (click)="reset()">{{ t('sessions.reset') }}</button>
          </div>
        </form>
      </details>

      @if (list.error()) {
        <st-load-error (retry)="list.reload()" />
      } @else {
        <st-table [columns]="columns()" [rows]="rows()" [loading]="!list.hasValue()" [clickable]="true" [caption]="t('nav.sessions')"
          [emptyTitle]="count() ? t('sessions.noMatch') : received() ? t('sessions.empty') : t('events.empty')" [emptyHelp]="'replays'"
          [emptyText]="count() ? '' : received() ? t('sessions.emptyCause') : t('events.emptyText')" (rowClick)="open($event)">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('user') { <code class="user" [title]="row.distinctId">{{ row.distinctId }}</code> }
              @case ('errorCount') { @if (row.errorCount) { <st-badge tone="danger">{{ row.errorCount }}</st-badge> } @else { 0 } }
              @case ('replay') { @if (row.hasReplay) { <st-badge tone="primary">{{ t('sessions.replay') }}</st-badge> } }
              @case ('page') { <span class="page-cell" [title]="row.entryUrl">{{ row.page }}</span> }
              @case ('startedAt') { <span class="nw">{{ row.startedAt }}</span> }
              @default { {{ row[col.key] }} }
            }
          </ng-template>
          @if (count()) { <button empty-action st-button variant="secondary" type="button" (click)="reset()">{{ t('sessions.reset') }}</button> }
          @if (!count() && received()) { <button empty-action st-button variant="primary" type="button" (click)="global.set(wide)">{{ t('observe.widen') }}</button> }
          @if (!count() && received()) { <a empty-action st-button routerLink="/settings/consent" [queryParams]="global.params()">{{ t('nav.consent') }}</a> }
          @if (!count() && received() === false) { <a empty-action st-button variant="primary" routerLink="/settings/install" [queryParams]="global.params()">{{ t('overview.install') }}</a> }
        </st-table>
        <nav class="row pager" [attr.aria-label]="t('sessions.pagination')">
          <button st-button size="sm" type="button" (click)="prev()" [disabled]="index() === 0">{{ t('sessions.prev') }}</button>
          <span class="muted small num">{{ t('sessions.pageN', { n: index() + 1 }) }}</span>
          <button st-button size="sm" type="button" (click)="next()" [disabled]="!valueOf(list)?.nextCursor || list.isLoading()">{{ t('sessions.next') }}</button>
        </nav>
      }
    </div></st-project-gate>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .filters summary { cursor: pointer; display: flex; align-items: center; gap: var(--sp-2); font-weight: 560; min-height: var(--hit); }
    .fields { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); margin-top: var(--sp-3); }
    .user { display: inline-block; max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    .page-cell { display: inline-block; max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    .nw { white-space: nowrap; }
    .pager { justify-content: flex-end; }
  `,
})
export class SessionsPage {
  protected readonly t = inject(I18n).t;
  protected readonly valueOf = valueOf;
  private readonly i18n = inject(I18n);
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly global = inject(GlobalFilters);

  protected readonly textFields = TEXT_FIELDS;
  protected readonly triFields: TriKey[] = [...TRI_KEYS];
  protected readonly f = toSignal(this.route.queryParams.pipe(map(parseSessionFilters)), { initialValue: parseSessionFilters({}) });
  protected readonly count = computed(() => activeCount(this.f()));
  protected readonly draft = signal<SessionFilters>(this.f());

  /** Cursor stack: pages[index] is the cursor of the page on screen. Reset whenever a filter changes. */
  private readonly pages = signal<(string | null)[]>([null]);
  protected readonly index = signal(0);

  protected readonly list = resource({
    params: () => {
      const g = this.global.value();
      return g.project ? { project: g.project, q: toSessionQuery(this.f(), g, rangeBounds(g), this.pages()[this.index()]) } : undefined;
    },
    loader: ({ params }) => this.api.sessions(params.project, params.q),
  });
  protected readonly received = everReceived(() => !this.count() && valueOf(this.list)?.items.length === 0);
  protected readonly wide = WIDE_FILTERS;

  constructor() {
    // New filters / period / project: back to page one, and the form mirrors the URL.
    effect(() => {
      const f = this.f(); const g = this.global.value();
      untracked(() => { this.draft.set(f); this.pages.set([null]); this.index.set(0); });
      void g;
    });
  }

  protected readonly sortOptions = computed(() => ['startedAt', 'durationMs', 'errorCount'].map((v) => ({ value: v, label: this.t('sessions.sort.' + v) })));
  protected readonly orderOptions = computed(() => ['desc', 'asc'].map((v) => ({ value: v, label: this.t('sessions.order.' + v) })));
  protected readonly triOptions = computed(() => [{ value: '', label: this.t('sessions.any') }, { value: 'true', label: this.t('sessions.yes') }, { value: 'false', label: this.t('sessions.no') }]);

  protected readonly columns = computed<Column[]>(() => [
    { key: 'startedAt', label: this.t('sessions.col.started') }, { key: 'user', label: this.t('sessions.col.user') }, { key: 'duration', label: this.t('sessions.col.duration'), num: true },
    { key: 'country', label: this.t('sessions.col.country') }, { key: 'device', label: this.t('sessions.col.device') }, { key: 'page', label: this.t('sessions.col.page') },
    { key: 'errorCount', label: this.t('sessions.col.errors'), num: true }, { key: 'replay', label: '' },
  ]);
  protected readonly rows = computed(() => (valueOf(this.list)?.items ?? []).map((s: SessionRow) => ({
    ...s, startedAt: this.i18n.date(s.startedAt), duration: fmtDuration(s.durationMs), country: countryName(s.country, this.i18n.lang()),
    device: [s.platform, s.os].filter(Boolean).join(' / ') || '-', page: shortUrl(s.entryUrl),
  })));

  protected setDraft(k: TextKey | TriKey, v: string): void { this.draft.update((d) => ({ ...d, [k]: v.trim() || null })); }
  private go(q: Record<string, unknown>): void { void this.router.navigate([], { queryParams: q, queryParamsHandling: 'merge' }); }
  protected patch(p: Partial<SessionFilters>): void { this.go(serializeSessionFilters(p)); }
  protected apply(e: Event): void { e.preventDefault(); this.go(serializeSessionFilters(this.draft())); }
  protected reset(): void { this.go(serializeSessionFilters(Object.fromEntries([...TEXT_KEYS, ...TRI_KEYS].map((k) => [k, null])))); }

  protected next(): void { const c = valueOf(this.list)?.nextCursor; if (c) { this.pages.update((p) => [...p.slice(0, this.index() + 1), c]); this.index.update((i) => i + 1); } }
  protected prev(): void { this.index.update((i) => Math.max(0, i - 1)); }
  protected open(row: { id: string }): void { void this.router.navigate(['/sessions', row.id], { queryParams: this.global.params() }); }
}
