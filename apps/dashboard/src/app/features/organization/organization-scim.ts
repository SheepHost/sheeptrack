import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Button, ConfirmSheet, EmptyState, Input, Select, Skeleton, Toasts } from '../../ui';
import { OrganizationApi, ScimActivity, ScimGroup, ScimRole, ScimState, ScimToken } from './organization.api';

export type ScimAction = 'create' | 'revoke' | 'role';

/** Maps a refused provisioning call to a message key. */
export const scimErrorKey = (e: unknown, action: ScimAction): string => {
  const status = e instanceof HttpErrorResponse ? e.status : 0;
  if (status === 402) return 'org.scim.moduleRequired';
  if (status === 403) return 'org.scim.forbidden';
  if (status === 409 && action === 'create') return 'org.scim.tooManyTokens';
  if (status === 404) return 'org.scim.gone';
  return 'org.scim.failed';
};

/** Activity label key: `scim.user.create` → `org.scim.act.user.create`; unknown actions show as they are. */
export const activityKey = (action: string) => 'org.scim.act.' + action.replace(/^scim\./, '');

/**
 * Organization > SSO > Provisioning (module `scim`): tokens for the identity provider, the base URL, the role of each pushed group and
 * the recent SCIM activity. Admins read, owners change (the server says so too). Shown inside st-premium-gate.
 */
@Component({
  selector: 'st-organization-scim',
  imports: [Button, ConfirmSheet, EmptyState, Input, NgTemplateOutlet, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #tokenList let-tokens>
      @for (k of tokens; track k.id) {
        <div class="token row" data-test="scim-token">
          <div class="grow">
            <strong>{{ k.name }}</strong>&ngsp;<code class="muted">{{ k.prefix }}…</code>
            <p class="muted small">{{ t('org.scim.createdAt', { date: i18n.date(k.createdAt) }) }} ·
              {{ k.lastUsedAt ? t('org.scim.lastUsed', { date: i18n.recent(k.lastUsedAt) }) : t('org.scim.neverUsed') }}</p>
          </div>
          <button st-button size="sm" variant="danger" type="button" [disabled]="!owner() || !!busy()" (click)="revoking.set(k)">{{ t('org.scim.revoke') }}</button>
        </div>
      } @empty {
        <p class="muted small">{{ t('org.scim.tokens.empty') }}</p>
      }
    </ng-template>
    @if (lapsed()) {
      <!-- Module lapsed (shown under the premium card): only the tokens left over, to revoke them. Nothing when there are none. -->
      @if (state(); as s) {
        @if (s.tokens.length) {
          <section class="stack card" data-test="scim-lapsed">
            <h2>{{ t('org.scim.title') }}</h2>
            <p class="muted small" role="status">{{ t('org.scim.lapsedTokens') }}</p>
            @if (!owner()) { <p class="muted small">{{ t('org.scim.ownerOnly') }}</p> }
            <ng-container *ngTemplateOutlet="tokenList; context: { $implicit: s.tokens }" />
          </section>
        }
      }
    } @else if (unavailable()) {
      <st-empty-state [title]="t('org.scim.unavailable')" data-test="scim-unavailable" />
    } @else if (failed()) {
      <st-empty-state [title]="t('org.scim.loadFailed')" />
    } @else {
      <st-skeleton class="cards" [loading]="!state()" [lines]="6">
        @if (state(); as s) {
          <section class="stack card" data-test="scim">
            <h2>{{ t('org.scim.title') }}</h2>
            <p class="muted small">{{ t('org.scim.hint') }}</p>
            @if (!s.moduleActive) { <p class="notice small" role="status">{{ t('org.scim.inactive') }}</p> }
            @if (!owner()) { <p class="muted small" role="status">{{ t('org.scim.ownerOnly') }}</p> }
            <p class="small">{{ t('org.scim.baseUrl') }}
              <code data-test="scim-base-url">{{ s.baseUrl }}</code>&ngsp;
              <button st-button size="sm" type="button" (click)="toasts.copy(s.baseUrl, 'org.scim.copied')">{{ t('org.scim.copy') }}</button></p>
            <p class="muted small">{{ t('org.scim.counts', { active: s.users.active, inactive: s.users.inactive }) }}</p>

            <h3>{{ t('org.scim.tokens') }}</h3>
            @if (created(); as c) {
              <div class="notice stack" role="status" data-test="scim-new-token">
                <p class="small"><strong>{{ t('org.scim.newToken', { name: c.name }) }}</strong> {{ t('org.scim.newTokenHint') }}</p>
                <code class="secret">{{ c.token }}</code>
                <div class="row">
                  <button st-button variant="primary" size="sm" type="button" (click)="toasts.copy(c.token, 'org.scim.copied')">{{ t('org.scim.copy') }}</button>
                  <button st-button size="sm" type="button" (click)="created.set(null)">{{ t('org.scim.done') }}</button>
                </div>
              </div>
            }
            <ng-container *ngTemplateOutlet="tokenList; context: { $implicit: s.tokens }" />
            <form class="row add" (submit)="create($event)" novalidate>
              <st-input [label]="t('org.scim.tokenName')" [placeholder]="t('org.scim.tokenNamePlaceholder')" [(value)]="name" [error]="nameError()" />
              <button st-button variant="primary" type="submit" [loading]="busy() === 'create'" [disabled]="!owner() || !s.moduleActive || (!!busy() && busy() !== 'create')">{{ t('org.scim.create') }}</button>
            </form>
          </section>

          <section class="stack card">
            <h2>{{ t('org.scim.roles') }}</h2>
            <p class="muted small">{{ t('org.scim.rolesHint') }}</p>
            <st-select class="default" data-test="scim-default-role" [label]="t('org.scim.defaultRole')" [options]="roleOptions()" [value]="shown('default', s.defaultRole)"
              [disabled]="!canEdit()" (valueChange)="setDefault($any($event))" />
            @for (g of s.groups; track g.id) {
              <div class="group row" data-test="scim-group" [attr.data-group]="g.displayName">
                <div class="grow"><strong>{{ g.displayName }}</strong>&ngsp;<span class="muted small">{{ g.members === 1 ? t('org.scim.members.one') : t('org.scim.members.many', { n: g.members }) }}</span></div>
                <st-select [label]="t('org.scim.groupRole', { group: g.displayName })" [hideLabel]="true" [options]="groupOptions()" [value]="shown(g.id, g.role ?? '')"
                  [disabled]="!canEdit()" (valueChange)="setGroup(g, $event)" />
              </div>
            } @empty {
              <p class="muted small">{{ t('org.scim.groups.empty') }}</p>
            }
          </section>

          <section class="stack card">
            <h2>{{ t('org.scim.activity') }}</h2>
            @for (a of s.activity; track a.id) {
              <div class="act" data-test="scim-activity">
                <span class="muted small when" [title]="i18n.date(a.ts)">{{ i18n.recent(a.ts) }}</span>
                <span>{{ label(a) }}@if (a.subject) {<span class="muted"> · </span><strong>{{ a.subject }}</strong>}@if (a.detail?.to !== undefined) {<span class="muted"> ({{ change(a) }})</span>}</span>
                <span class="muted small">{{ who(a) }}</span>
              </div>
            } @empty {
              <p class="muted small">{{ t('org.scim.activity.empty') }}</p>
            }
          </section>
        }
      </st-skeleton>
    }
    <st-confirm-sheet [open]="!!revoking()" (openChange)="$event || revoking.set(null)" [title]="t('org.scim.revoke')"
      [message]="t('org.scim.revokeConfirm', { name: revoking()?.name ?? '' })" [confirmLabel]="t('org.scim.revoke')" [danger]="true" (confirmed)="revoke()" />
  `,
  styles: `
    :host { display: block; } /* no gap: the closed confirmation sheets are children too */
    .card { max-width: 48rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .grow { flex: 1 1 14rem; min-width: 0; }
    code { overflow-wrap: anywhere; } h3 { margin: var(--sp-2) 0 0; font-size: var(--fs-15, 15px); }
    .token, .group { padding-top: var(--sp-3); border-top: 1px solid var(--border); } .token p { margin: 0; }
    .notice { background: var(--surface-2); border-radius: var(--r-control); padding: var(--sp-3) var(--sp-4); }
    .notice p { margin: 0; } .secret { font-size: var(--fs-13); user-select: all; }
    .add { align-items: end; } .add st-input { flex: 1 1 14rem; }
    .default { max-width: 16rem; }
    .act { display: grid; grid-template-columns: 8.5rem 1fr auto; gap: var(--sp-3); align-items: baseline; padding: var(--sp-2) 0; border-top: 1px solid var(--border); }
    .act span { min-width: 0; overflow-wrap: anywhere; }
    @media (max-width: 720px) { .act { grid-template-columns: 1fr; gap: var(--sp-1); } }
  `,
})
export class OrganizationScim {
  readonly orgId = input.required<string>();
  /** Only owners change provisioning (the server checks it too); admins can read it. */
  readonly owner = input(false);
  /** The organization no longer has the module: only the tokens left over show, so an owner can still revoke them. */
  readonly lapsed = input(false);
  private readonly api = inject(OrganizationApi);
  protected readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly state = signal<ScimState | null>(null);
  protected readonly failed = signal(false);
  /** The server has no provisioning (edition without the module: route absent). */
  protected readonly unavailable = signal(false);
  protected readonly name = signal('');
  protected readonly nameError = signal('');
  /** The token just created: its secret is shown once, until the owner dismisses it. */
  protected readonly created = signal<(ScimToken & { token: string }) | null>(null);
  protected readonly revoking = signal<ScimToken | null>(null);
  /** The call in flight ('create', 'revoke', 'role:<id>', 'default'): one at a time. */
  protected readonly busy = signal('');
  /**
   * The role picked and being saved, by select ('default' or a group id). A select keeps what was picked in its own value: binding it to
   * this, then back to the stored role when the call ends, is what puts it back on the stored role after a refusal.
   */
  private readonly picked = signal<Record<string, string>>({});
  protected shown(key: string, stored: string): string { return this.picked()[key] ?? stored; }
  private async pick(key: string, value: string, save: () => Promise<boolean>): Promise<void> {
    this.picked.update((p) => ({ ...p, [key]: value }));
    try { await save(); } finally { this.picked.update(({ [key]: _, ...rest }) => rest); }
  }
  protected readonly canEdit = computed(() => this.owner() && !!this.state()?.moduleActive && !this.busy());
  protected readonly roleOptions = computed(() => (['viewer', 'member', 'admin'] as const).map((r) => ({ value: r, label: this.t('role.' + r) })));
  protected readonly groupOptions = computed(() => [{ value: '', label: this.t('org.scim.noRole') }, ...this.roleOptions()]);

  constructor() {
    effect(() => {
      const id = this.orgId();
      untracked(() => {
        this.name.set(''); this.nameError.set(''); this.created.set(null); this.revoking.set(null); this.busy.set(''); this.picked.set({});
        void this.load(id);
      });
    });
  }

  private current(id: string) { return this.orgId() === id; }

  private async load(id: string, quiet = false): Promise<void> {
    if (!quiet) { this.state.set(null); this.failed.set(false); this.unavailable.set(false); }
    try {
      const s = await firstValueFrom(this.api.scim(id));
      if (this.current(id)) this.state.set(s);
    } catch (e) {
      if (!this.current(id) || quiet) return;
      if (e instanceof HttpErrorResponse && e.status === 404) this.unavailable.set(true);
      else this.failed.set(true);
    }
  }

  private async run(key: string, action: ScimAction, call: (id: string) => Promise<unknown>, onError?: (m: string) => void): Promise<boolean> {
    const id = this.orgId();
    if (this.busy()) return false;
    this.busy.set(key);
    try { await call(id); return true; }
    catch (e) { const m = this.t(scimErrorKey(e, action)); if (this.current(id)) { if (onError) onError(m); else this.toasts.show(m, 'error'); } return false; }
    finally { this.busy.set(''); }
  }

  protected async create(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const name = this.name().trim();
    this.nameError.set('');
    if (!name) { this.nameError.set(this.t('auth.required')); return; }
    if (name.length > 80) { this.nameError.set(this.t('org.scim.nameTooLong')); return; }
    const id = this.orgId();
    let made: (ScimToken & { token: string }) | null = null;
    const ok = await this.run('create', 'create', async (o) => { made = await firstValueFrom(this.api.createScimToken(o, name)); }, (m) => this.nameError.set(m));
    if (!ok || !made || !this.current(id)) return;
    this.name.set('');
    this.created.set(made);
    await this.load(id, true);
  }

  protected async revoke(): Promise<void> {
    const k = this.revoking(), id = this.orgId();
    if (!k) return;
    if (!(await this.run('revoke', 'revoke', (o) => firstValueFrom(this.api.revokeScimToken(o, k.id))))) return;
    if (!this.current(id)) return;
    if (this.created()?.id === k.id) this.created.set(null);
    this.toasts.show(this.t('org.scim.revoked', { name: k.name }), 'success');
    await this.load(id, true);
  }

  protected async setDefault(role: ScimRole): Promise<void> {
    const s = this.state(), id = this.orgId();
    if (!s || role === s.defaultRole) return;
    await this.pick('default', role, () => this.saveRole(id, 'default', (o) => firstValueFrom(this.api.setScimDefaultRole(o, role))));
  }

  protected async setGroup(g: ScimGroup, value: string): Promise<void> {
    const role = (value || null) as ScimRole | null, id = this.orgId();
    if (role === g.role) return;
    await this.pick(g.id, value, () => this.saveRole(id, 'role:' + g.id, (o) => firstValueFrom(this.api.setScimGroupRole(o, g.id, role))));
  }

  /** Saves, then reloads (on a refusal too: the stored roles are what the selects go back to). */
  private async saveRole(id: string, key: string, call: (id: string) => Promise<unknown>): Promise<boolean> {
    const ok = await this.run(key, 'role', call);
    if (!this.current(id)) return ok;
    if (ok) this.toasts.show(this.t('org.scim.roleSaved'), 'success');
    await this.load(id, true);
    return ok;
  }

  protected label(a: ScimActivity): string {
    const k = activityKey(a.action), s = this.t(k);
    return s === k ? a.action : s;
  }

  protected change(a: ScimActivity): string {
    const r = (x: string | null | undefined) => (x ? this.t('role.' + x) : this.t('org.scim.noRole'));
    return `${r(a.detail?.from)} → ${r(a.detail?.to)}`;
  }

  protected who(a: ScimActivity): string {
    if (a.by.kind === 'token') return this.t('org.scim.byToken', { name: a.by.name ?? '?' });
    if (a.by.kind === 'user') return a.by.name ?? this.t('org.scim.byFormerMember');
    return this.t('org.scim.bySystem');
  }
}
