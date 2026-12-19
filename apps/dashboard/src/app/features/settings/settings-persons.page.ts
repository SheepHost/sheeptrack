import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { deniedText } from '../observe/denied';
import { Button, Column, ConfirmSheet, Input, Table, Toasts } from '../../ui';
import { PersonHit, SettingsApi } from './settings.api';
import { SettingsNoProject } from './no-project';

/** File name for a downloaded export: the identifier is kept recognisable but never lets a path or a control character through. */
export function exportFileName(distinctId: string): string {
  const safe = distinctId.replace(/[^\p{L}\p{N}._@-]+/gu, '_').replace(/^[._]+/, '').slice(0, 80);
  return 'person-' + (safe || 'export') + '.json';
}

/** Right of access and right of erasure for one person (SEC-05): search by distinct_id or email, export as JSON, erase after a typed confirmation. */
@Component({
  selector: 'st-settings-persons-page',
  imports: [SettingsNoProject, Button, ConfirmSheet, Input, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!ws.project() && !ws.loading()) {
        <st-settings-no-project />
      } @else if (!ws.isAdmin()) {
        <section class="card stack"><h2>{{ t('gdpr.title') }}</h2><p class="muted" role="status">{{ t('gdpr.adminOnly') }}</p></section>
      } @else if (!ws.can('view_personal_data')) {
        <section class="card stack" data-test="capability-gate"><h2>{{ t('gdpr.title') }}</h2><p class="muted" role="status">{{ denied() }}</p></section>
      } @else {
        <section class="card stack">
          <header class="card-head"><div><h2>{{ t('gdpr.title') }}</h2><p class="muted small">{{ t('gdpr.hint') }}</p></div></header>
          <form class="row search" (submit)="search($event)" novalidate>
            <st-input class="grow" [label]="t('gdpr.query')" type="search" [placeholder]="t('gdpr.placeholder')" [(value)]="query" [error]="queryError()" />
            <button st-button variant="primary" type="submit" [loading]="searching()">{{ t('gdpr.search') }}</button>
          </form>
          @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
          @if (searched()) {
            <st-table [columns]="columns()" [rows]="hits()" [caption]="t('gdpr.title')" [emptyTitle]="t('gdpr.none')" [emptyText]="t('gdpr.noneHint')" [stack]="true">
              <ng-template #stCell let-row let-col="col">
                @switch (col.key) {
                  @case ('distinctId') { <code>{{ row.distinctId }}</code> }
                  @case ('email') { {{ row.email ?? '-' }} }
                  @case ('lastSeen') { {{ i18n.date(row.lastSeen) }} }
                  @case ('actions') {
                    <span class="row tight">
                      @if (ws.can('export_data')) { <button st-button size="sm" type="button" [loading]="exporting() === row.distinctId" [disabled]="!!exporting()" (click)="exportPerson(row.distinctId)">{{ t('gdpr.export') }}</button> }
                      <button st-button size="sm" variant="danger" type="button" [disabled]="erasing()" (click)="target.set(row.distinctId)">{{ t('gdpr.erase') }}</button>
                    </span>
                  }
                }
              </ng-template>
            </st-table>
            @if (truncated()) { <p class="muted small" role="status">{{ t('gdpr.truncated') }}</p> }
            @if (exactOffer(); as id) {
              <p class="muted small">{{ t('gdpr.exactHint') }}</p>
              <div class="row"><button st-button type="button" (click)="useExact(id)">{{ t('gdpr.exact', { id }) }}</button></div>
            }
          }
        </section>
      }
    </div>
    <st-confirm-sheet [open]="!!target()" (openChange)="$event || target.set(null)" [title]="t('gdpr.erase')" [message]="t('gdpr.eraseConfirm', { id: target() ?? '' })"
      [danger]="true" [requireText]="t('gdpr.eraseWord')" [confirmLabel]="t('gdpr.erase')" (confirmed)="erase()" />
  `,
  styles: `
    .search { align-items: end; } .grow { flex: 1; min-width: 0; } .err { color: var(--danger-text); } .tight { gap: var(--sp-1); flex-wrap: nowrap; }
    code { overflow-wrap: anywhere; }
    /* phones: the field keeps the full width (its placeholder fits), the button goes underneath */
    @media (max-width: 480px) { .search { flex-direction: column; align-items: stretch; } }
  `,
})
export class SettingsPersonsPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly denied = computed(() => deniedText(this.t, this.ws.restriction(), 'view_personal_data'));
  protected readonly query = signal('');
  protected readonly queryError = signal('');
  protected readonly error = signal('');
  protected readonly searching = signal(false);
  protected readonly searched = signal<string | null>(null);
  protected readonly hits = signal<PersonHit[]>([]);
  protected readonly truncated = signal(false);
  protected readonly exporting = signal<string | null>(null);
  protected readonly erasing = signal(false);
  protected readonly target = signal<string | null>(null);
  private seq = 0;
  protected readonly columns = computed<Column<PersonHit>[]>(() => [
    { key: 'distinctId', label: this.t('gdpr.distinctId') }, { key: 'email', label: this.t('gdpr.email') }, { key: 'lastSeen', label: this.t('gdpr.lastSeen') }, { key: 'actions', label: '' },
  ]);
  /** A person known only through its events has no row to find: the exact identifier typed can still be exported or erased. */
  protected readonly exactOffer = computed(() => {
    const q = this.searched();
    return q && !this.hits().some((h) => h.distinctId === q) ? q : null;
  });

  constructor() {
    // Another project: the results of the previous one must not stay on screen (nor be erased by mistake).
    const projectId = computed(() => this.ws.project()?.id ?? null); // compared by value: a refreshed project object of the same project keeps the screen
    effect(() => { projectId(); untracked(() => { this.seq++; this.reset(); }); });
  }

  private reset(): void {
    this.query.set(''); this.queryError.set(''); this.error.set(''); this.searched.set(null); this.hits.set([]); this.truncated.set(false); this.target.set(null); this.searching.set(false);
  }

  private fail(e: unknown, fallback: string): string {
    return this.t((e as HttpErrorResponse).status === 403 ? 'gdpr.forbidden' : fallback);
  }

  protected async search(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.ws.project(), q = this.query().trim();
    if (!p || this.searching()) return;
    if (q.length < 2) { this.queryError.set(this.t('gdpr.tooShort')); return; }
    this.queryError.set(''); this.error.set(''); this.searching.set(true);
    const n = ++this.seq;
    try {
      const r = await firstValueFrom(this.api.searchPersons(p.id, q));
      if (n !== this.seq) return;
      this.hits.set(r.items); this.truncated.set(r.truncated); this.searched.set(q);
    } catch (err) { if (n === this.seq) { this.hits.set([]); this.searched.set(null); this.error.set(this.fail(err, 'gdpr.searchFailed')); } }
    finally { if (n === this.seq) this.searching.set(false); }
  }

  protected useExact(id: string): void {
    this.hits.set([{ distinctId: id, email: null, firstSeen: '', lastSeen: '' }]); this.truncated.set(false);
  }

  protected async exportPerson(id: string): Promise<void> {
    const p = this.ws.project();
    if (!p || this.exporting()) return;
    this.exporting.set(id); this.error.set('');
    const n = this.seq;
    try {
      const data = await firstValueFrom(this.api.exportPerson(p.id, id));
      if (n !== this.seq) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = exportFileName(id); a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      this.toasts.show(this.t('gdpr.exported'), 'success');
    } catch (err) { if (n === this.seq) this.error.set(this.fail(err, 'gdpr.exportFailed')); }
    finally { this.exporting.set(null); }
  }

  protected async erase(): Promise<void> {
    const p = this.ws.project(), id = this.target();
    if (!p || !id || this.erasing()) return;
    this.erasing.set(true); this.error.set('');
    const n = this.seq;
    try {
      const r = await firstValueFrom(this.api.erasePerson(p.id, id));
      if (n !== this.seq) return;
      this.hits.update((l) => l.filter((h) => h.distinctId !== id));
      this.searched.update((q) => (q === id ? null : q));
      this.toasts.show(this.t('gdpr.erased', { events: r.events, sessions: r.sessions, blobs: r.blobs }), 'success');
    } catch (err) { if (n === this.seq) this.error.set(this.fail(err, 'gdpr.eraseFailed')); }
    finally { this.erasing.set(false); if (n === this.seq) this.target.set(null); }
  }
}
