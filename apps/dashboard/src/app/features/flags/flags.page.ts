import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Lock, Plus, Server } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { FlagRow, FlagsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { deniedText } from '../observe/denied';
import { Badge, Button, Column, ConfirmSheet, EmptyState, Icon, Input, SegmentedControl, Select, Table, Toasts, Toggle } from '../../ui';
import { canWriteFlag } from './flag.model';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';

const SINCE: Record<string, number> = { '24h': 864e5, '7d': 7 * 864e5, '30d': 30 * 864e5 };

@Component({
  selector: 'st-flags-page',
  imports: [ProjectGate, HelpLink, Badge, Button, ConfirmSheet, EmptyState, Icon, Input, SegmentedControl, Select, Table, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('flags.title') }}</h1><st-help-link view="flags" />
        @if ((loading() || allRows().length) && ws.can('manage_flags')) { <button st-button variant="primary" type="button" (click)="create()"><st-icon [icon]="plus" [size]="16" /> {{ t('flags.new') }}</button> }
      </div>
      @if (loading() || allRows().length) {
      <div class="row filters" role="search">
        <st-input class="grow" type="search" [label]="t('flags.search')" [(value)]="q" />
        <st-segmented [label]="t('flags.state')" [options]="states()" [(value)]="state" />
        <st-select [label]="t('flags.env')" [options]="envs()" [value]="env()" (valueChange)="setEnv($event)" />
        <st-select [label]="t('flags.modified')" [options]="mods()" [(value)]="modified" />
      </div>
      }
      @if (truncated()) { <p class="notice small" role="status">{{ t('flags.truncated', { n: allRows().length }) }}</p> }
      @if (restricted()) { <p class="notice small" role="status" data-test="capability-notice"><st-icon [icon]="lock" [size]="14" /> {{ denied() }}</p> }
      @else if (lockedRows()) { <p class="notice small" role="status"><st-icon [icon]="lock" [size]="14" /> {{ t(viewer() ? 'flags.viewerLocked' : 'flags.prodLocked') }}</p> }

      @if (failed()) {
        <st-empty-state [title]="t('flags.loadError')" [description]="t('flags.loadErrorHint')"><button st-button type="button" (click)="load()">{{ t('flags.retry') }}</button></st-empty-state>
      } @else if (!loading() && !allRows().length) {
        <st-empty-state [title]="t('flags.empty')" [description]="t('flags.emptyHint')" [help]="'feature-flags'">@if (ws.can('manage_flags')) { <button st-button variant="primary" type="button" (click)="create()">{{ t('flags.createFirst') }}</button> }</st-empty-state>
      } @else {
        <st-table [columns]="columns()" [rows]="rows()" [loading]="loading()" [caption]="t('flags.title')" [clickable]="true" [emptyTitle]="t('flags.noMatch')" (rowClick)="open($event)">
          <ng-template #stCell let-row let-col="col">
            <span class="cell" [class.pending]="pending().has(row.id)">
              @switch (col.key) {
                @case ('key') {
                  <span class="key"><strong class="mono">{{ row.key }}</strong> @if (row.name) { <span class="small muted">{{ row.name }}</span> }</span>
                  @if (row.serverOnly) { <st-badge [title]="t('flags.serverOnlyHint')"><st-icon [icon]="server" [size]="12" />&nbsp;server_only</st-badge> }
                }
                @case ('environment') { <st-badge>{{ row.environment }}</st-badge> }
                @case ('active') {
                  <span class="stop" (click)="$event.stopPropagation()">
                    <st-toggle [label]="t('flags.toggleLabel', { key: row.key })" [checked]="row.active" [intercept]="true" [busy]="pending().has(row.id)"
                      [disabled]="!canWrite(row)" [title]="canWrite(row) ? '' : lockedText()" (requested)="request(row, $event)" />
                  </span>
                  @if (!canWrite(row)) { <st-icon [icon]="lock" [size]="14" [label]="lockedText()" /> }
                  @if (row.active && !row.effectiveActive) { <st-badge tone="warning">{{ t('flags.blocked') }}</st-badge> }
                  @if (row.scheduleOn || row.scheduleOff) { <st-badge>{{ t('flags.scheduled') }}</st-badge> }
                }
                @case ('rolloutPercent') { <span class="num">{{ row.rolloutPercent }}{{ i18n.pctSign() }}</span> }
                @case ('updatedAt') { <span class="small muted" [title]="i18n.date(row.updatedAt)">{{ i18n.recent(row.updatedAt) }}</span> }
              }
            </span>
          </ng-template>
          <button empty-action st-button type="button" (click)="reset()">{{ t('flags.clear') }}</button>
        </st-table>
      }
    </div></st-project-gate>
    <st-confirm-sheet [(open)]="confirm" [title]="t('flags.prodToggleTitle', { state: confirmNext() ? t('flags.on') : t('flags.off') })"
      [message]="t('flags.prodToggleMsg', { key: confirmRow()?.key ?? '' })" [confirmLabel]="confirmNext() ? t('flags.turnOn') : t('flags.turnOff')" (confirmed)="applyToggle()" />
  `,
  styles: `
    /* One row from tablet up; on phones search and state span, the two selects share a row */
    .filters { display: grid; grid-template-columns: minmax(160px, 1fr) auto auto auto; gap: var(--sp-3); align-items: end; }
    .filters > * { min-width: 0; }
    /* Beside the menu there is no room for four controls on one line: the search takes its own, so no label wraps or gets cut. */
    @media (max-width: 1180px) { .filters { grid-template-columns: auto auto auto; justify-content: start; } .filters > st-input { grid-column: 1 / -1; } }
    @media (max-width: 600px) {
      .filters { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      .filters > st-input, .filters > st-segmented { grid-column: 1 / -1; }
    }
    .notice { display: flex; gap: var(--sp-2); align-items: center; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .cell { display: inline-flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; transition: opacity var(--dur-fast) var(--ease); }
    .cell.pending { opacity: 0.7; }
    .key { display: grid; }
    .key strong { overflow-wrap: anywhere; min-width: min(12ch, 30vw); }
  `,
})
export class FlagsPage {
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(FlagsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly plus = Plus;
  protected readonly lock = Lock;
  protected readonly server = Server;

  protected readonly q = signal('');
  protected readonly state = signal('all');
  protected readonly modified = signal('any');
  protected readonly env = computed(() => this.filters.value().env ?? '');
  protected readonly allRows = signal<FlagRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  /** More flags than the page could read: the list is cut, say so. */
  protected readonly truncated = signal(false);
  protected readonly pending = signal<ReadonlySet<string>>(new Set());
  protected readonly confirm = signal(false);
  protected readonly confirmRow = signal<FlagRow | null>(null);
  protected readonly confirmNext = signal(false);

  protected readonly states = computed(() => [{ value: 'all', label: this.t('flags.state.all') }, { value: 'on', label: this.t('flags.state.on') }, { value: 'off', label: this.t('flags.state.off') }]);
  protected readonly envs = computed(() => [{ value: '', label: this.t('flags.env.all') }, { value: 'prod', label: 'prod' }, { value: 'dev', label: 'dev' }]);
  protected readonly mods = computed(() => [{ value: 'any', label: this.t('flags.mod.any') }, { value: '24h', label: this.t('flags.mod.24h') }, { value: '7d', label: this.t('flags.mod.7d') }, { value: '30d', label: this.t('flags.mod.30d') }]);
  protected readonly columns = computed<Column[]>(() => [
    // On phones the environment (already a filter) and the date give way to the key
    { key: 'key', label: this.t('flags.key') }, { key: 'environment', label: this.t('flags.env'), narrow: 'hide' }, { key: 'active', label: this.t('flags.state') },
    { key: 'rolloutPercent', label: this.t('flags.rollout'), num: true }, { key: 'updatedAt', label: this.t('flags.modified'), narrow: 'hide' },
  ]);
  /** Filtering by key/name, state, environment and date is done here, on every page of the list the API returned. */
  protected readonly rows = computed(() => {
    const q = this.q().trim().toLowerCase(), s = this.state(), env = this.env(), since = SINCE[this.modified()];
    return this.allRows().filter((r) =>
      (!q || r.key.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)) && (s === 'all' || r.active === (s === 'on')) &&
      (!env || r.environment === env) && (!since || Date.now() - new Date(r.updatedAt).getTime() < since));
  });
  /** A role that cannot change any flag, whatever its environment. */
  protected readonly viewer = computed(() => !canWriteFlag(this.ws.role(), 'dev'));
  protected readonly lockedText = computed(() => (this.restricted() ? this.denied() : this.t(this.viewer() ? 'flags.viewerLocked' : 'flags.prodLockedRow')));
  /** The built-in role could change flags, but the custom role took manage_flags away. */
  protected readonly restricted = computed(() => canWriteFlag(this.ws.role(), 'dev') && !this.ws.can('manage_flags'));
  protected readonly denied = computed(() => deniedText(this.t, this.ws.restriction(), 'manage_flags'));
  protected readonly lockedRows = computed(() => !this.restricted() && this.rows().some((r) => !this.canWrite(r)));

  constructor() {
    effect(() => { if (this.filters.value().project) untracked(() => void this.load()); });
  }

  protected canWrite(r: FlagRow): boolean { return canWriteFlag(this.ws.role(), r.environment) && this.ws.can('manage_flags'); }
  protected setEnv(v: string): void { void this.filters.set({ env: v || null }); }
  protected reset(): void { this.q.set(''); this.state.set('all'); this.modified.set('any'); void this.filters.set({ env: null }); }
  protected create(): void { void this.router.navigate(['/flags', 'new'], { queryParams: this.filters.params() }); }
  protected open(r: FlagRow): void { void this.router.navigate(['/flags', r.id], { queryParams: this.filters.params() }); }

  protected async load(): Promise<void> {
    const p = this.filters.value().project;
    if (!p) return;
    this.loading.set(true); this.failed.set(false);
    const stale = () => this.filters.value().project !== p;
    try { const r = await this.api.listAll(p, {}); if (!stale()) { this.allRows.set(r.rows); this.truncated.set(r.truncated); } }
    catch { if (!stale()) this.failed.set(true); } finally { if (!stale()) this.loading.set(false); }
  }

  /** Prod asks for confirmation first; dev toggles at once. */
  protected request(r: FlagRow, next: boolean): void {
    if (r.environment === 'prod') { this.confirmRow.set(r); this.confirmNext.set(next); this.confirm.set(true); } else void this.toggle(r, next);
  }
  protected applyToggle(): void { const r = this.confirmRow(); if (r) void this.toggle(r, this.confirmNext()); }

  /** Optimistic: the switch moves and the row dims (opacity .7) at once; on failure it springs back and a toast explains. */
  private async toggle(r: FlagRow, next: boolean): Promise<void> {
    const p = this.filters.value().project;
    if (!p || this.pending().has(r.id)) return;
    const patch = (fn: (f: FlagRow) => FlagRow) => this.allRows.update((l) => l.map((f) => (f.id === r.id ? fn(f) : f)));
    this.pending.update((s) => new Set(s).add(r.id));
    patch((f) => ({ ...f, active: next }));
    try {
      const fresh = await firstValueFrom(this.api.toggle(p, r.id, next));
      patch(() => fresh);
    } catch {
      patch((f) => ({ ...f, active: r.active }));
      this.toasts.show(this.t('flags.toggleFailed', { key: r.key }), 'error');
    } finally {
      this.pending.update((s) => { const n = new Set(s); n.delete(r.id); return n; });
    }
  }
}
