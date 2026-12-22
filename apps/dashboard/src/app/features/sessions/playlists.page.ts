import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, resource, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ObserveApi, Playlist } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Column, ConfirmSheet, Input, Sheet, Table, Toasts } from '../../ui';
import { valueOf } from '../observe/format';
import { LoadError } from '../observe/load-error';
import { ProjectGate } from '../observe/project-gate';
import { PLAYLIST_NAME_MAX, applySavedFilters } from './sessions.logic';
import { SessionsTabs } from './sessions-tabs';

/** Playlists of the project: saved filters (open the list with them) and collections (sessions picked by hand). */
@Component({
  selector: 'st-playlists-page',
  imports: [ProjectGate, Badge, Button, ConfirmSheet, Input, LoadError, SessionsTabs, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate capability="view_replays">@if (ws.can('view_replays')) {<div class="page">
      <div class="page-head">
        <h1>{{ t('playlists.title') }}</h1>
        @if (ws.canWrite()) {
          <div class="row"><button st-button variant="primary" type="button" (click)="createOpen.set(true)">{{ t('playlists.newCollection') }}</button></div>
        }
      </div>
      <!-- Under the title on both pages (Replays and Playlists): the switch stays at the same place when you change tab. -->
      <st-sessions-tabs active="playlists" />
      <p class="muted small">{{ t('playlists.intro') }}</p>

      @if (list.error()) {
        <st-load-error (retry)="list.reload()" />
      } @else {
        <st-table [columns]="columns()" [rows]="rows()" [loading]="!list.hasValue()" [clickable]="true" [caption]="t('playlists.title')"
          [emptyTitle]="t('playlists.empty')" [emptyText]="t('playlists.emptyText')" [stack]="true" (rowClick)="open($event)">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('kind') { <st-badge>{{ t('playlists.kind.' + row.kind) }}</st-badge> }
              @case ('actions') {
                <span class="row nw">
                  <button st-button size="sm" variant="ghost" type="button" [disabled]="busy()" (click)="$event.stopPropagation(); startRename(row)" (keydown)="$event.stopPropagation()">{{ t('playlists.rename') }}</button>
                  <button st-button size="sm" variant="ghost" type="button" [disabled]="busy()" (click)="$event.stopPropagation(); toDelete.set(row)" (keydown)="$event.stopPropagation()">{{ t('playlists.delete') }}</button>
                </span>
              }
              @default { {{ row[col.key] }} }
            }
          </ng-template>
        </st-table>
      }
    </div>}</st-project-gate>

    <st-sheet [(open)]="createOpen" [title]="t('playlists.newCollection')">
      <form class="stack" (submit)="create($event)">
        <p class="small muted">{{ t('playlists.collectionHint') }}</p>
        <st-input [label]="t('playlists.name')" [(value)]="newName" [required]="true" [maxlength]="nameMax" />
      </form>
      <ng-container sheet-actions>
        <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!newName().trim()" (click)="create()">{{ t('playlists.create') }}</button>
      </ng-container>
    </st-sheet>

    <st-sheet [open]="!!renaming()" (openChange)="!$event && renaming.set(null)" [title]="t('playlists.rename')">
      <form class="stack" (submit)="rename($event)"><st-input [label]="t('playlists.name')" [(value)]="renameName" [required]="true" [maxlength]="nameMax" /></form>
      <ng-container sheet-actions>
        <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!renameName().trim()" (click)="rename()">{{ t('playlists.save') }}</button>
      </ng-container>
    </st-sheet>

    <st-confirm-sheet [open]="!!toDelete()" (openChange)="!$event && toDelete.set(null)" [title]="t('playlists.delete')" [message]="t('playlists.deleteConfirm', { name: toDelete()?.name ?? '' })"
      [confirmLabel]="t('playlists.delete')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `.page { grid-template-columns: minmax(0, 1fr); } .nw { white-space: nowrap; flex-wrap: nowrap; }`,
})
export class PlaylistsPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  private readonly global = inject(GlobalFilters);
  private readonly toasts = inject(Toasts);
  protected readonly ws = inject(Workspace);
  protected readonly nameMax = PLAYLIST_NAME_MAX;

  protected readonly list = resource({
    params: () => (this.ws.can('view_replays') ? this.global.value().project ?? undefined : undefined),
    loader: ({ params }) => this.api.playlists(params),
  });
  protected readonly columns = computed<Column[]>(() => [
    { key: 'name', label: this.t('playlists.name') }, { key: 'kind', label: this.t('playlists.kindLabel') },
    { key: 'count', label: this.t('playlists.sessions'), num: true }, { key: 'updated', label: this.t('playlists.updated'), nowrap: true },
    ...(this.ws.canWrite() ? [{ key: 'actions', label: '' }] : []),
  ]);
  protected readonly rows = computed(() => (valueOf(this.list) ?? []).map((p) => ({
    ...p, count: p.sessionCount ?? '-', updated: this.i18n.date(p.updatedAt),
  })));

  protected readonly createOpen = signal(false);
  /** Separate drafts: a cancelled rename must not name the next new collection. */
  protected readonly newName = signal('');
  protected readonly renameName = signal('');
  /** One playlist mutation at a time (create, rename, delete): the busy state then always matches the pending request. */
  protected readonly busy = signal(false);
  protected readonly renaming = signal<Playlist | null>(null);
  protected readonly toDelete = signal<Playlist | null>(null);

  protected open(p: Playlist): void {
    const q = p.kind === 'collection' ? { playlist: p.id } : applySavedFilters(p.filters);
    void this.router.navigate(['/sessions'], { queryParams: { ...this.global.params(), ...q } });
  }

  protected async create(e?: Event): Promise<void> {
    e?.preventDefault();
    const p = this.global.value().project, name = this.newName().trim();
    if (!p || !name || this.busy()) return;
    await this.run(async () => {
      // Saved filters are created from the session list ("Save filters"); here only collections, filled from the player.
      await this.api.createPlaylist(p, { name, kind: 'collection' });
      this.createOpen.set(false); this.newName.set('');
    });
  }

  protected startRename(p: Playlist): void { this.renameName.set(p.name); this.renaming.set(p); }

  protected async rename(e?: Event): Promise<void> {
    e?.preventDefault();
    const p = this.global.value().project, r = this.renaming(), name = this.renameName().trim();
    if (!p || !r || !name || this.busy()) return;
    await this.run(async () => { await this.api.renamePlaylist(p, r.id, name); this.renaming.set(null); this.renameName.set(''); });
  }

  protected async remove(): Promise<void> {
    const p = this.global.value().project, d = this.toDelete();
    if (!p || !d || this.busy()) return;
    await this.run(async () => { await this.api.deletePlaylist(p, d.id); this.toDelete.set(null); });
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try { await fn(); this.list.reload(); } catch (e) {
      this.toasts.show(this.t(e instanceof HttpErrorResponse && e.status === 403 ? 'observe.forbidden' : 'observe.saveFailed'), 'error');
    } finally { this.busy.set(false); }
  }
}
