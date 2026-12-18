import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Capability } from '../../core/models';
import { Badge, Button, Column, ConfirmSheet, Input, Sheet, Table, Toasts } from '../../ui';
import { Select } from '../../ui/select';
import { CUSTOM_ROLE_BASES, capsOfBase, inUse, removedFor, removedOf, roleErrorKey } from './custom-roles.logic';
import { Entitlements } from './entitlements';
import { CustomRole, CustomRoleBase, CustomRolesInfo, OrganizationApi } from './organization.api';
import { PremiumGate } from './premium-gate';

/**
 * Organization > Roles (module custom_roles): a custom role is a built-in base role with capabilities taken away, so it never gives more
 * than its base. Admins without a custom role create, edit and delete them; deleting a role in use asks which role replaces it. Without
 * the module the roles stay readable and can be deleted (their members then get a built-in role), not created, edited or given.
 */
@Component({
  selector: 'st-organization-roles',
  imports: [Badge, Button, ConfirmSheet, Input, PremiumGate, Select, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (missing()) {
      <st-premium-gate module="custom_roles"><p class="card muted" role="status" data-test="roles-missing">{{ t('roles.noEdition') }}</p></st-premium-gate>
    } @else {
      <section class="stack">
        <div class="page-head">
          <div class="stack tight"><h2>{{ t('roles.title') }}</h2><p class="muted small">{{ t('roles.hint') }}</p></div>
          @if (canCreate()) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('roles.new') }}</button> }
        </div>
        @if (info() && !info()!.moduleActive) {
          @if (info()!.roles.length) { <p class="notice small" role="status" data-test="roles-lapsed">{{ t('roles.lapsed') }}</p> }
          <st-premium-gate module="custom_roles" />
        }
        @if (!canManage()) { <p class="muted small" role="status" data-test="roles-readonly">{{ t('roles.readOnly') }}</p> }
        @if (failed()) { <p class="err" role="alert">{{ t('roles.loadFailed') }} <button st-button size="sm" type="button" (click)="reload.emit()">{{ t('offline.retry') }}</button></p> }
        <st-table [columns]="cols()" [rows]="info()?.roles ?? []" [loading]="loading()" [caption]="t('roles.title')" [emptyTitle]="t('roles.empty')" [emptyText]="t('roles.emptyText')" [stack]="true">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('name') { <strong>{{ row.name }}</strong> @if (row.description) { <span class="muted small desc">{{ row.description }}</span> } }
              @case ('base') { <st-badge>{{ t('role.' + row.baseRole) }}</st-badge> }
              @case ('removed') { <span class="small">{{ removedText(row) }}</span> }
              @case ('usage') { <span class="small num">{{ t('roles.usage', { members: row.members, projects: row.projects }) }}</span> }
              @case ('actions') {
                @if (canManage()) {
                  <span class="row tight">
                    @if (info()?.moduleActive) { <button st-button size="sm" type="button" (click)="openEdit(row)">{{ t('roles.edit') }}</button> }
                    <button st-button size="sm" variant="danger" type="button" (click)="askDelete(row)">{{ t('roles.delete') }}</button>
                  </span>
                }
              }
            }
          </ng-template>
        </st-table>
      </section>
    }

    <st-sheet [(open)]="editing" [title]="editId() ? t('roles.editTitle') : t('roles.new')">
      <form class="stack" (submit)="save($event)" novalidate>
        <st-input [label]="t('roles.name')" [required]="true" [(value)]="name" [error]="nameError()" />
        <st-input [label]="t('roles.description')" [(value)]="description" />
        <st-select [label]="t('roles.base')" [options]="baseOptions()" [value]="base()" (valueChange)="base.set($any($event))" />
        <p class="muted small">{{ t('roles.baseHint') }}</p>
        <fieldset class="caps">
          <legend>{{ t('roles.caps') }}</legend>
          <p class="muted small">{{ t('roles.capsHint', { role: t('role.' + base()) }) }}</p>
          @for (c of shownCaps(); track c.key) {
            <label class="chk" [class.locked]="c.locked">
              <input type="checkbox" [checked]="!c.locked && !unticked().has(c.key)" [disabled]="c.locked" (change)="tick(c.key, $any($event.target).checked)" />
              <span>{{ t('roles.cap.' + c.key) }}</span>
            </label>
            @if (c.locked) { <p class="muted small sub">{{ t('roles.lockedHint') }}</p> }
          }
        </fieldset>
        @if (formError()) { <p class="err" role="alert">{{ formError() }}</p> }
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ editId() ? t('roles.save') : t('roles.create') }}</button></div>
      </form>
    </st-sheet>

    <st-sheet [open]="!!replacing()" (openChange)="$event || replacing.set(null)" [title]="t('roles.delete')">
      @if (replacing(); as r) {
        <form class="stack" (submit)="confirmReplace($event)" novalidate>
          <p>{{ t('roles.inUse', { name: r.role.name, members: r.members, projects: r.projects }) }}</p>
          <st-select [label]="t('roles.replaceWith')" [options]="replaceOptions()" [(value)]="replaceWith" />
          <p class="muted small">{{ t('roles.replaceHint') }}</p>
          @if (formError()) { <p class="err" role="alert">{{ formError() }}</p> }
          <div class="row"><button st-button variant="danger" type="submit" [loading]="busy()">{{ t('roles.deleteReplace') }}</button></div>
        </form>
      }
    </st-sheet>

    <st-confirm-sheet [open]="!!deleting()" (openChange)="$event || deleting.set(null)" [title]="t('roles.delete')"
      [message]="t('roles.deleteConfirm', { name: deleting()?.name ?? '' })" [danger]="true" [confirmLabel]="t('roles.delete')" (confirmed)="remove()" />
  `,
  styles: `
    .tight { gap: var(--sp-1); } .row.tight { flex-wrap: nowrap; }
    .desc { display: block; }
    .err { color: var(--danger-text); }
    .caps { display: grid; gap: var(--sp-1); margin: 0; padding: 0; border: 0; min-width: 0; }
    .caps legend { padding: 0; margin-bottom: var(--sp-1); font-size: var(--fs-13); font-weight: 560; }
    .chk.locked { cursor: default; color: var(--text-2); }
    .sub { margin: calc(-1 * var(--sp-2)) 0 var(--sp-1) calc(16px + var(--sp-2)); }
  `,
})
export class OrganizationRoles {
  readonly orgId = input.required<string>();
  /** Roles of the organization; null while loading or when the list could not be read. */
  readonly info = input<CustomRolesInfo | null>(null);
  readonly loading = input(false);
  readonly failed = input(false);
  /** The commercial edition is not loaded (the roles route answers 404). */
  readonly missing = input(false);
  /** Owner, or admin without a custom role: custom roles always take member management away. */
  readonly canManage = input(false);
  /** A role was created, changed or deleted: the page reloads roles and members. */
  readonly changed = output<void>();
  readonly reload = output<void>();

  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  protected readonly ent = inject(Entitlements);
  protected readonly t = inject(I18n).t;

  protected readonly editing = signal(false);
  protected readonly editId = signal<string | null>(null);
  protected readonly name = signal('');
  protected readonly description = signal('');
  protected readonly base = signal<CustomRoleBase>('member');
  /** Capabilities of the base the admin unticked (kept = ticked). */
  protected readonly unticked = signal<ReadonlySet<Capability>>(new Set());
  protected readonly nameError = signal('');
  protected readonly formError = signal('');
  protected readonly busy = signal(false);
  protected readonly deleting = signal<CustomRole | null>(null);
  protected readonly replacing = signal<{ role: CustomRole; members: number; projects: number } | null>(null);
  protected readonly replaceWith = signal('viewer');

  protected readonly canCreate = computed(() => this.canManage() && !!this.info()?.moduleActive);
  protected readonly baseOptions = computed(() => CUSTOM_ROLE_BASES.map((b) => ({ value: b, label: this.t('role.' + b) })));
  protected readonly shownCaps = computed(() => capsOfBase(this.info()?.capabilities ?? [], this.base()));
  protected readonly cols = computed<Column<CustomRole>[]>(() => [
    { key: 'name', label: this.t('roles.name') }, { key: 'base', label: this.t('roles.base') }, { key: 'removed', label: this.t('roles.removed') },
    { key: 'usage', label: this.t('roles.used') }, { key: 'actions', label: '' },
  ]);
  /** Built-in roles first (viewer, the narrowest, by default), then the other custom roles when the module is on (the server needs it). */
  protected readonly replaceOptions = computed(() => {
    const r = this.replacing()?.role;
    const builtIn = CUSTOM_ROLE_BASES.map((b) => ({ value: b, label: this.t('role.' + b) }));
    const custom = this.info()?.moduleActive ? (this.info()?.roles ?? []).filter((x) => x.id !== r?.id).map((x) => ({ value: x.id, label: this.t('roles.option', { name: x.name }) })) : [];
    return [...builtIn, ...custom];
  });

  protected removedText(r: CustomRole): string {
    const caps = removedOf(this.info()?.capabilities ?? [], r);
    return caps.length ? caps.map((c) => this.t('roles.cap.' + c)).join(', ') : this.t('roles.removesNothing');
  }

  protected openNew(): void {
    this.editId.set(null); this.name.set(''); this.description.set(''); this.base.set('member'); this.unticked.set(new Set());
    this.nameError.set(''); this.formError.set(''); this.editing.set(true);
  }

  protected openEdit(r: CustomRole): void {
    this.editId.set(r.id); this.name.set(r.name); this.description.set(r.description); this.base.set(r.baseRole);
    this.unticked.set(new Set(r.removed)); this.nameError.set(''); this.formError.set(''); this.editing.set(true);
  }

  protected tick(c: Capability, kept: boolean): void {
    this.unticked.update((s) => {
      const n = new Set(s);
      if (kept) n.delete(c);
      else n.add(c);
      return n;
    });
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const name = this.name().trim().replace(/\s+/g, ' ');
    this.nameError.set(''); this.formError.set('');
    if (!name) { this.nameError.set(this.t('auth.required')); return; }
    if (name.length > 60) { this.nameError.set(this.t('roles.nameTooLong')); return; }
    const body = { name, description: this.description().trim(), baseRole: this.base(), removed: removedFor(this.info()?.capabilities ?? [], this.base(), this.unticked()) };
    this.busy.set(true);
    try {
      const id = this.editId();
      await firstValueFrom(id ? this.api.updateCustomRole(this.orgId(), id, body) : this.api.createCustomRole(this.orgId(), body));
      this.editing.set(false);
      this.toasts.show(this.t(id ? 'roles.saved' : 'roles.created'), 'success');
      this.changed.emit();
    } catch (err) {
      const key = roleErrorKey(err);
      if (key === 'roles.nameTaken' || key === 'roles.nameBuiltIn') this.nameError.set(this.t(key)); else this.formError.set(this.t(key));
    } finally { this.busy.set(false); }
  }

  protected askDelete(r: CustomRole): void {
    this.formError.set('');
    if (r.members + r.projects > 0) { this.replaceWith.set('viewer'); this.replacing.set({ role: r, members: r.members, projects: r.projects }); }
    else this.deleting.set(r);
  }

  /** Delete of a role nobody holds. Someone got it meanwhile (409 role_in_use): ask for the replacement instead. */
  protected async remove(): Promise<void> {
    const r = this.deleting();
    if (!r) return;
    try { await firstValueFrom(this.api.deleteCustomRole(this.orgId(), r.id)); this.toasts.show(this.t('roles.deleted'), 'success'); this.changed.emit(); }
    catch (err) {
      const used = inUse(err);
      if (used) { this.replaceWith.set('viewer'); this.replacing.set({ role: r, members: used.members, projects: used.projects }); }
      else this.toasts.show(this.t(roleErrorKey(err)), 'error');
    }
  }

  protected async confirmReplace(e: Event): Promise<void> {
    e.preventDefault();
    const r = this.replacing();
    if (!r || this.busy()) return;
    this.busy.set(true); this.formError.set('');
    try {
      await firstValueFrom(this.api.deleteCustomRole(this.orgId(), r.role.id, this.replaceWith()));
      this.replacing.set(null);
      this.toasts.show(this.t('roles.deleted'), 'success');
      this.changed.emit();
    } catch (err) { this.formError.set(this.t(roleErrorKey(err))); } finally { this.busy.set(false); }
  }
}
