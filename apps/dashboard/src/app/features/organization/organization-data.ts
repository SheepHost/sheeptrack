import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Button, ConfirmSheet, Toasts } from '../../ui';
import { formatBytes } from '../admin/admin.logic';
import { DeletionStatus, OrgExport, OrganizationApi } from './organization.api';

/** Message key of a failed export. A cut connection (0) or a proxy timeout (502, 504) does not stop the server: the archive appears in the list once written. */
export const exportErrorKey = (err: unknown): string => {
  const s = err instanceof HttpErrorResponse ? err.status : -1;
  return s === 409 ? 'org.data.running' : s === 429 ? 'org.data.busy' : s === 0 || s === 502 || s === 504 ? 'org.data.pending' : 'org.data.failed';
};

/** Organization > Data (owners): full export of the organization, and its deletion after a grace period (FR-ORG-12). */
@Component({
  selector: 'st-organization-data',
  imports: [Button, ConfirmSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="org-export">
      <h2 id="org-export">{{ t('org.data.export') }}</h2>
      <p class="muted small">{{ t('org.data.exportHint') }}</p>
      @if (exporting()) { <p class="small" role="status">{{ t('org.data.exporting') }}</p> }
      @if (exportError(); as key) { <p class="small" [class.err]="key !== 'org.data.pending' && key !== 'org.data.truncated'" role="alert">{{ t(key) }}</p> }
      <div class="row">
        <button st-button variant="primary" type="button" [loading]="exporting()" (click)="create()">{{ t('org.data.create') }}</button>
        <button st-button type="button" (click)="loadExports()">{{ t('org.data.refresh') }}</button>
      </div>
      @if (exports(); as list) {
        <h3>{{ t('org.data.archives') }}</h3>
        @if (list.length) {
          <ul class="files">
            @for (x of list; track x.id) {
              <li class="row"><span class="grow">{{ i18n.date(x.createdAt) }} <span class="muted small num">{{ size(x.bytes) }}</span></span>
                <a st-button size="sm" [href]="url(x.id)" download [attr.aria-label]="t('org.data.downloadOf', { date: i18n.date(x.createdAt) })">{{ t('org.data.download') }}</a></li>
            }
          </ul>
        } @else { <p class="muted small">{{ t('org.data.none') }}</p> }
      } @else if (listFailed()) { <p class="err small" role="alert">{{ t('org.data.listFailed') }}</p> }
    </section>

    @if (deletion(); as d) {
      @if (d.pending || auth.tenancy() === 'multi') {
        <section class="card stack" aria-labelledby="org-delete">
          <h2 id="org-delete">{{ t('org.data.delete') }}</h2>
          @if (d.pending) {
            <p role="status">{{ t('org.data.deletePending', { date: i18n.date(d.scheduledAt!) }) }}</p>
            <div class="row"><button st-button type="button" [loading]="busy()" (click)="cancel()">{{ t('org.data.deleteCancel') }}</button></div>
          } @else {
            <p class="muted small">{{ graceText('org.data.deleteHint') }}</p>
            @if (deleteError(); as key) { <p class="err" role="alert">{{ t(key) }}</p> }
            <div class="row"><button st-button variant="danger" type="button" [loading]="busy()" (click)="deleteError.set(''); asking.set(true)">{{ t('org.data.delete') }}</button></div>
          }
        </section>
      }
    } @else if (deletionFailed()) {
      <section class="card row"><p class="err grow" role="alert">{{ t('org.data.statusFailed') }}</p><button st-button size="sm" type="button" (click)="loadDeletion()">{{ t('offline.retry') }}</button></section>
    }

    <st-confirm-sheet [(open)]="asking" [title]="t('org.data.delete')" [message]="graceText('org.data.deleteConfirm')" [requireText]="orgName()"
      [danger]="true" [confirmLabel]="t('org.data.delete')" (confirmed)="remove()" />
  `,
  styles: `:host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); } .err { color: var(--danger-text); } .grow { flex: 1 1 auto; min-width: 0; }
    .files { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); } .files li { flex-wrap: nowrap; }`,
})
export class OrganizationData {
  readonly orgId = input.required<string>();
  readonly orgName = input.required<string>();
  /** The deletion was scheduled or cancelled: the page shows its own notice from it. */
  readonly changed = output<void>();
  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  protected readonly auth = inject(Auth);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly exports = signal<OrgExport[] | null>(null);
  protected readonly listFailed = signal(false);
  /** Organization whose export runs: another one can be opened meanwhile. */
  private readonly exportingOrg = signal<string | null>(null);
  protected readonly exporting = computed(() => this.exportingOrg() === this.orgId());
  protected readonly exportError = signal('');
  protected readonly deletion = signal<DeletionStatus | null>(null);
  protected readonly deletionFailed = signal(false);
  protected readonly deleteError = signal('');
  protected readonly asking = signal(false);
  protected readonly busy = signal(false);

  constructor() {
    effect(() => {
      this.orgId();
      untracked(() => {
        this.exports.set(null); this.exportError.set(''); this.deletion.set(null); this.deleteError.set(''); this.asking.set(false);
        void this.loadExports(); void this.loadDeletion();
      });
    });
  }

  protected size(bytes: number): string { return formatBytes(this.i18n.lang(), bytes); }
  protected url(id: string): string { return this.api.exportUrl(this.orgId(), id); }
  /** The sentence for the grace period of the instance; without one the data goes with the next nightly task. */
  protected graceText(key: string): string {
    const days = this.deletion()?.graceDays ?? 0;
    return this.t(days > 0 ? key : key + '.now', { name: this.orgName(), days });
  }

  protected async loadExports(): Promise<void> {
    const id = this.orgId();
    try { const l = await firstValueFrom(this.api.exports(id)); if (id === this.orgId()) { this.exports.set(l); this.listFailed.set(false); } }
    catch { if (id === this.orgId()) { this.exports.set(null); this.listFailed.set(true); } }
  }

  protected async loadDeletion(): Promise<void> {
    const id = this.orgId();
    this.deletionFailed.set(false);
    try { const d = await firstValueFrom(this.api.deletion(id)); if (id === this.orgId()) this.deletion.set(d); }
    catch { if (id === this.orgId()) this.deletionFailed.set(true); }
  }

  protected async create(): Promise<void> {
    const id = this.orgId();
    if (this.exportingOrg()) return;
    this.exportingOrg.set(id); this.exportError.set('');
    try {
      const x = await firstValueFrom(this.api.createExport(id));
      if (id === this.orgId()) { if (x.eventsTruncated) this.exportError.set('org.data.truncated'); else this.toasts.show(this.t('org.data.created'), 'success'); }
    } catch (err) { if (id === this.orgId()) this.exportError.set(exportErrorKey(err)); }
    finally { this.exportingOrg.set(null); }
    if (id === this.orgId()) await this.loadExports();
  }

  protected async remove(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const d = await firstValueFrom(this.api.requestDeletion(id));
      if (id === this.orgId()) this.deletion.update((x) => ({ graceDays: x?.graceDays ?? 0, ...d }));
      this.toasts.show(this.t('org.data.deleteDone'), 'success'); this.changed.emit();
    } catch (err) {
      if (id === this.orgId()) this.deleteError.set(err instanceof HttpErrorResponse && err.status === 409 ? 'org.data.deleteSub' : 'org.data.deleteFailed');
    } finally { this.busy.set(false); }
  }

  protected async cancel(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.cancelDeletion(id));
      if (id === this.orgId()) this.deletion.update((d) => d && { ...d, pending: false, requestedAt: null, scheduledAt: null });
      this.toasts.show(this.t('org.data.deleteCancelled'), 'success'); this.changed.emit();
    } catch { this.toasts.show(this.t('org.data.cancelFailed'), 'error'); } finally { this.busy.set(false); }
  }
}
