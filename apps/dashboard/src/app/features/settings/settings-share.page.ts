import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { deniedText } from '../observe/denied';
import { Badge, Button, Column, ConfirmSheet, Table, Toasts } from '../../ui';
import { SettingsNoProject } from './no-project';
import { SettingsApi, ShareLink } from './settings.api';

/** A member revokes the links they made; an admin revokes any (the server decides, the button just follows). */
export const canRevokeLink = (l: ShareLink, admin: boolean): boolean => l.status === 'active' && (admin || l.mine);

/** Share links of the project (FR-PRJ-10): who can still open what, and the revoke button. The URL itself is shown once, at creation. */
@Component({
  selector: 'st-settings-share-page',
  imports: [Badge, Button, ConfirmSheet, RouterLink, SettingsNoProject, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!ws.project() && !ws.loading()) {
        <st-settings-no-project />
      } @else if (!ws.can('view_replays')) {
        <section class="card stack" data-test="capability-gate"><h2>{{ t('settings.share') }}</h2><p class="muted" role="status">{{ denied() }}</p></section>
      } @else {
        <section class="card stack">
          <header class="card-head"><div><h2>{{ t('settings.share') }}</h2><p class="muted small">{{ t('share.hint') }}</p></div></header>
          @if (error()) { <p class="err" role="alert">{{ error() }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p> }
          <st-table [columns]="columns()" [rows]="links()" [loading]="loading()" [caption]="t('settings.share')" [emptyTitle]="t('share.empty')" [emptyText]="t('share.emptyText')" [stack]="true">
            <ng-template #stCell let-row let-col="col">
              @switch (col.key) {
                @case ('target') {
                  @if (row.targetKind === 'project') { <st-badge tone="primary">{{ t('share.project') }}</st-badge> }
                  @else { <a [routerLink]="['/sessions', row.targetId]" [queryParams]="filters.params()"><code>{{ row.targetId }}</code></a> }
                }
                @case ('password') { @if (row.hasPassword) { <st-badge tone="primary">{{ t('share.withPassword') }}</st-badge> } @else { <span class="muted">{{ t('share.noPassword') }}</span> } }
                @case ('status') { <st-badge [tone]="row.status === 'active' ? 'success' : row.status === 'revoked' ? 'danger' : 'neutral'">{{ t('share.status.' + row.status) }}</st-badge> }
                @case ('actions') { @if (canRevoke(row)) { <button st-button size="sm" variant="danger" type="button" [attr.aria-label]="t('share.revoke') + ' ' + (row.targetId ?? t('share.project'))" (click)="revoking.set(row)">{{ t('share.revoke') }}</button> } }
                @default { {{ cellText(row, col.key) }} }
              }
            </ng-template>
          </st-table>
        </section>
      }
    </div>
    <st-confirm-sheet [open]="!!revoking()" (openChange)="$event || revoking.set(null)" [title]="t('share.revoke')" [message]="t('share.revokeConfirm')"
      [danger]="true" [confirmLabel]="t('share.revoke')" (confirmed)="revoke()" />
  `,
  styles: `.err { color: var(--danger-text); } code { overflow-wrap: anywhere; }`,
})
export class SettingsSharePage {
  protected readonly ws = inject(Workspace);
  protected readonly filters = inject(GlobalFilters);
  private readonly api = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly links = signal<ShareLink[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly revoking = signal<ShareLink | null>(null);
  protected readonly columns = computed<Column<ShareLink>[]>(() => [
    { key: 'target', label: this.t('share.target') }, { key: 'createdAt', label: this.t('projects.created') }, { key: 'expiresAt', label: this.t('share.expires') },
    { key: 'password', label: this.t('share.password') }, { key: 'status', label: this.t('keys.status') }, { key: 'actions', label: '' },
  ]);

  /** Share links are replays: a custom role without view_replays cannot list them (the server refuses with 403 capability_required). */
  protected readonly denied = computed(() => deniedText(this.t, this.ws.restriction(), 'view_replays'));

  constructor() { effect(() => { if (this.ws.project() && this.ws.can('view_replays')) untracked(() => void this.load()); }); }

  protected canRevoke(l: ShareLink): boolean { return canRevokeLink(l, this.ws.isAdmin()); }

  protected cellText(l: ShareLink, key: string): string {
    if (key === 'expiresAt') return l.expiresAt ? this.i18n.date(l.expiresAt) : this.t('share.never');
    return this.i18n.date(l.createdAt);
  }

  protected async load(): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    this.loading.set(true); this.error.set('');
    const stale = () => this.ws.project()?.id !== p.id;
    try { const l = await firstValueFrom(this.api.shareLinks(p.id)); if (!stale()) this.links.set(l); }
    catch (e) { if (!stale()) { this.links.set([]); this.error.set(this.t((e as { status?: number }).status === 403 ? 'share.forbidden' : 'share.loadFailed')); } }
    finally { if (!stale()) this.loading.set(false); }
  }

  protected async revoke(): Promise<void> {
    const p = this.ws.project(), l = this.revoking();
    if (!p || !l) return;
    // Optimistic: the row flips to revoked at once, rolled back with a toast if the server refuses.
    const before = this.links();
    this.links.set(before.map((x) => (x.id === l.id ? { ...x, status: 'revoked', revokedAt: new Date().toISOString() } : x)));
    try { await firstValueFrom(this.api.revokeShareLink(p.id, l.id)); this.toasts.show(this.t('share.revokedToast'), 'success'); }
    catch (e) {
      if (this.ws.project()?.id === p.id) this.links.set(before);
      // Already revoked elsewhere: the list is out of date, not the action wrong.
      const gone = (e as { status?: number }).status === 404;
      this.toasts.show(this.t(gone ? 'share.alreadyRevoked' : 'share.failed'), gone ? 'info' : 'error');
      if (gone) void this.load();
    }
  }
}
