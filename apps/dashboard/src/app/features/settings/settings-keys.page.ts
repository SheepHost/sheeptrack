import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Column, ConfirmSheet, Input, Sheet, Table, Toasts } from '../../ui';
import { ApiKey, NewApiKey, READ_ONLY_AREAS, SCOPES, SCOPE_AREAS, Scope, SettingsApi } from './settings.api';
import { HelpLink } from '../help/help-link';
import { SettingsNoProject } from './no-project';
import { nameProblem } from './settings.logic';
import { SettingsPublicKey } from './settings-public-key';

/** Private API keys (FR-PRJ-08): the secret is shown once, at creation or rotation. */
@Component({
  selector: 'st-settings-keys-page',
  imports: [HelpLink, SettingsNoProject, SettingsPublicKey, Badge, Button, ConfirmSheet, Input, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (!ws.project() && !ws.loading()) {
        <st-settings-no-project />
      } @else {
        <st-settings-public-key />
        <section class="card stack">
        <header class="card-head">
          <div><div class="row tight"><h2>{{ t('settings.keys') }}</h2><st-help-link view="settings/keys" /></div><p class="muted small">{{ t('keys.hint') }}</p></div>
          @if (canEdit()) { <button st-button variant="primary" type="button" (click)="openCreate()">{{ t('keys.new') }}</button> }
        </header>
        @if (!canEdit()) { <p class="muted" role="status">{{ t('keys.forbidden') }}</p> } @else {
        @if (error()) { <p class="err" role="alert">{{ error() }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p> }
        <st-table [columns]="columns()" [rows]="keys()" [loading]="loading()" [caption]="t('settings.keys')" [emptyTitle]="t('keys.empty')" [emptyHelp]="'projets-et-cles'" [emptyText]="t('keys.emptyText')" [stack]="true">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('scopes') { <span class="scopes">@for (s of row.scopes; track s) { <st-badge>{{ s }}</st-badge> }</span> }
              @case ('lastUsedAt') { <span class="nw">{{ cellText(row, 'lastUsedAt') }}</span><span class="created muted caption nw">{{ t('projects.created') }} {{ cellText(row, 'createdAt') }}</span> }
              @case ('name') { {{ row.name }}<code class="pfx muted caption"><span class="sr-only">{{ t('keys.prefix') }} </span>{{ row.prefix }}…</code> }
              @case ('status') { <st-badge [tone]="row.revokedAt ? 'danger' : 'success'">{{ row.revokedAt ? t('keys.revoked') : t('keys.active') }}</st-badge> }
              @case ('actions') {
                @if (!row.revokedAt && canEdit()) {
                  <span class="row tight">
                    <button st-button size="sm" type="button" (click)="rotating.set(row)">{{ t('keys.rotate') }}</button>
                    <button st-button size="sm" variant="danger" type="button" (click)="revoking.set(row)">{{ t('keys.revoke') }}</button>
                  </span>
                }
              }
              @default { {{ cellText(row, col.key) }} }
            }
          </ng-template>
        </st-table>
        }
        </section>
      }
    </div>

    <st-sheet [(open)]="creating" [title]="t('keys.new')">
      <form class="stack" (submit)="create($event)" novalidate>
        <st-input [label]="t('projects.name')" [required]="true" [(value)]="name" [error]="nameError()" />
        <fieldset class="stack">
          <legend class="small">{{ t('keys.scopes') }}</legend>
          @for (s of scopes; track s) {
            <label class="scope"><input type="checkbox" [checked]="picked().includes(s)" (change)="toggle(s)" /> <strong>{{ s }}</strong> <span class="muted small">{{ t('keys.scope.' + s) }}</span></label>
          }
        </fieldset>
        @if (scopeError()) { <p class="err small" role="alert">{{ scopeError() }}</p> }
        <details class="stack" [open]="hasAreaScope()">
          <summary class="small">{{ t('keys.areas') }}</summary>
          <p class="muted small">{{ t('keys.areasHint') }}</p>
          @if (areaOverridden()) { <p class="warn small" role="status">{{ t('keys.areaOverridden') }}</p> }
          @for (a of areas; track a) {
            <fieldset class="row area"><legend class="small"><strong>{{ t('keys.area.' + a) }}</strong></legend>
              <label class="row tight"><input type="checkbox" [checked]="picked().includes(scopeOf(a, 'read'))" (change)="toggle(scopeOf(a, 'read'))" /> <span class="small">{{ t('keys.areaRead') }}</span></label>
              @if (!readOnly(a)) {
                <label class="row tight"><input type="checkbox" [checked]="picked().includes(scopeOf(a, 'write'))" (change)="toggle(scopeOf(a, 'write'))" /> <span class="small">{{ t('keys.areaWrite') }}</span></label>
              }
            </fieldset>
          }
        </details>
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('keys.create') }}</button></div>
      </form>
    </st-sheet>

    <st-sheet [open]="!!secret()" (openChange)="$event || secret.set(null)" [title]="t('keys.secretTitle')">
      @if (secret(); as k) {
        <p class="small">{{ t('keys.secretHint') }}</p>
        <pre class="code" tabindex="0">{{ k.secret }}</pre>
      }
      <ng-container sheet-actions><button st-button variant="primary" type="button" (click)="toasts.copy(secret()?.secret ?? '', 'keys.copied')">{{ t('keys.copy') }}</button></ng-container>
    </st-sheet>

    <st-confirm-sheet [open]="!!rotating()" (openChange)="$event || rotating.set(null)" [title]="t('keys.rotate')" [message]="t('keys.rotateConfirm', { name: rotating()?.name ?? '' })"
      [confirmLabel]="t('keys.rotate')" (confirmed)="rotate()" />
    <st-confirm-sheet [open]="!!revoking()" (openChange)="$event || revoking.set(null)" [title]="t('keys.revoke')" [message]="t('keys.revokeConfirm', { name: revoking()?.name ?? '' })"
      [danger]="true" [confirmLabel]="t('keys.revoke')" (confirmed)="revoke()" />
  `,
  styles: `
    .area { gap: var(--sp-3); } .area legend { float: left; flex: 1; } .warn { color: var(--warning-text, var(--danger-text)); margin: 0; }
    .tight { gap: var(--sp-1); flex-wrap: nowrap; } .err { color: var(--danger-text); }
    /* scope badges wrap inside a bounded column instead of making it as wide as all of them */
    .scopes { display: flex; flex-wrap: wrap; gap: var(--sp-1); max-width: 24ch; }
    /* last use, with the creation date under it: one column instead of two keeps the row actions in view */
    .nw { white-space: nowrap; } .created { display: block; } .pfx { display: block; font-weight: 400; }
    /* a scope's description wraps in its own column, aligned with its name, not under the checkbox */
    .scope { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: baseline; gap: var(--sp-2); min-height: var(--hit); padding-block: var(--sp-1); cursor: pointer; }
    .scope input { align-self: center; width: 16px; height: 16px; }
    details > summary { display: flex; align-items: center; min-height: var(--hit); cursor: pointer; font-weight: 560; }
    fieldset { border: 0; padding: 0; margin: 0; } .code { margin: 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; user-select: all; }
  `,
})
export class SettingsKeysPage {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly scopes = SCOPES;
  protected readonly areas = SCOPE_AREAS;
  protected readonly keys = signal<ApiKey[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly creating = signal(false);
  protected readonly busy = signal(false);
  protected readonly name = signal('');
  protected readonly nameError = signal('');
  protected readonly scopeError = signal('');
  protected readonly picked = signal<Scope[]>(['read']);
  protected readonly secret = signal<NewApiKey | null>(null);
  protected readonly rotating = signal<ApiKey | null>(null);
  protected readonly revoking = signal<ApiKey | null>(null);
  /** Admin whose custom role (if any) kept manage_project. */
  protected readonly canEdit = computed(() => this.ws.isAdmin() && this.ws.can('manage_project'));
  protected readonly columns = computed<Column<ApiKey>[]>(() => [
    { key: 'name', label: this.t('projects.name') }, { key: 'scopes', label: this.t('keys.scopes') },
    { key: 'lastUsedAt', label: this.t('keys.lastUsed') }, { key: 'status', label: this.t('keys.status') },
    { key: 'actions', label: '' },
  ]);

  constructor() { effect(() => { if (this.ws.project() && this.canEdit()) untracked(() => void this.load()); }); }

  protected cellText(k: ApiKey, key: string): string {
    if (key === 'lastUsedAt') return k.lastUsedAt ? this.i18n.date(k.lastUsedAt) : this.t('keys.never');
    return key === 'createdAt' ? this.i18n.date(k.createdAt) : k.name;
  }

  protected async load(): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    this.loading.set(true); this.error.set('');
    const stale = () => this.ws.project()?.id !== p.id;
    try { const k = await firstValueFrom(this.api.keys(p.id)); if (!stale()) this.keys.set(k); }
    catch (e) { if (!stale()) { this.keys.set([]); this.error.set(this.t((e as { status?: number }).status === 403 ? 'keys.forbidden' : 'keys.loadFailed')); } }
    finally { if (!stale()) this.loading.set(false); }
  }

  protected openCreate(): void { this.name.set(''); this.nameError.set(''); this.scopeError.set(''); this.picked.set(['read']); this.creating.set(true); }
  protected scopeOf(area: (typeof SCOPE_AREAS)[number], mode: 'read' | 'write'): Scope { return `${area}:${mode}` as Scope; }
  protected readOnly(area: (typeof SCOPE_AREAS)[number]): boolean { return READ_ONLY_AREAS.includes(area); }
  protected hasAreaScope(): boolean { return this.picked().some((s) => s.includes(':')); }
  /** `read` or `write` ticked next to an area scope: the wildcard still opens every area. Kept (it may be intended), but said. */
  protected areaOverridden(): boolean { const p = this.picked(); return this.hasAreaScope() && (p.includes('read') || p.includes('write')); }
  protected toggle(s: Scope): void { this.scopeError.set(''); this.picked.update((a) => (a.includes(s) ? a.filter((x) => x !== s) : [...a, s])); }

  protected async create(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.ws.project();
    if (!p || this.busy()) return;
    this.nameError.set(nameProblem(this.t, this.name())); this.scopeError.set(this.picked().length ? '' : this.t('keys.scopeRequired'));
    if (this.nameError() || this.scopeError()) return;
    this.busy.set(true);
    try {
      this.secret.set(await firstValueFrom(this.api.createKey(p.id, this.name().trim(), this.picked())));
      this.creating.set(false); await this.load();
    } catch { this.toasts.show(this.t('keys.failed'), 'error'); } finally { this.busy.set(false); }
  }

  protected async rotate(): Promise<void> {
    const p = this.ws.project(), k = this.rotating();
    if (!p || !k) return;
    try { this.secret.set(await firstValueFrom(this.api.rotateKey(p.id, k.id))); await this.load(); }
    catch { this.toasts.show(this.t('keys.failed'), 'error'); }
  }

  protected async revoke(): Promise<void> {
    const p = this.ws.project(), k = this.revoking();
    if (!p || !k) return;
    // Optimistic: the row flips to revoked at once, rolled back with a toast if the server refuses.
    const before = this.keys();
    this.keys.set(before.map((x) => (x.id === k.id ? { ...x, revokedAt: new Date().toISOString() } : x)));
    try { await firstValueFrom(this.api.revokeKey(p.id, k.id)); this.toasts.show(this.t('keys.revokedToast'), 'success'); }
    catch { this.keys.set(before); this.toasts.show(this.t('keys.failed'), 'error'); }
  }
}
