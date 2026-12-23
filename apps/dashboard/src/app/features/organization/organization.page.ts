import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, ParamMap, Router } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { filter, firstValueFrom, Observable } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Capability, Role } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Column, ConfirmSheet, EmptyState, Input, SegmentedControl, Sheet, Table, Toasts } from '../../ui';
import { Select } from '../../ui/select';
import { CustomRolesInfo, Invitation, Limits, Member, OrgDetail, OrganizationApi } from './organization.api';
import { OrganizationRoles } from './organization-roles';
import { isBuiltIn, roleErrorKey } from './custom-roles.logic';
import { formatBytes } from '../admin/admin.logic';
import { deniedText } from '../observe/denied';
import { ContractStatusStore } from '../legal/contract-status';
import { OrganizationContract } from './organization-contract';
import { OrganizationData } from './organization-data';
import { OrganizationAudit } from './organization-audit';
import { OrganizationSupport } from './organization-support';
import { OrganizationUsage } from './organization-usage';
import { OrganizationBilling } from './organization-billing';
import { Entitlements } from './entitlements';
import { OrganizationS3Export } from './organization-s3-export';
import { OrganizationSso } from './organization-sso';
import { OrganizationScim } from './organization-scim';
import { PremiumGate } from './premium-gate';
import { HelpLink } from '../help/help-link';
import { ProjectMember, SettingsApi } from '../settings/settings.api';
import { nameProblem } from '../settings/settings.logic';

const ROLES: Role[] = ['owner', 'admin', 'member', 'viewer'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The tab to open: the Plan tab after Stripe Checkout (?billing=…) or with ?tab=plan, else ?tab=sso / roles / usage / data / privacy, else members. */
export function initialTab(q: Pick<ParamMap, 'has' | 'get'>): string {
  if (q.has('billing')) return 'plan';
  const tab = q.get('tab');
  return tab === 'plan' || tab === 'data' || tab === 'sso' || tab === 'roles' || tab === 'usage' || tab === 'privacy' ? tab : 'members';
}

/** Message key of a refused invitation: the reasons the server names, or a generic one. */
export const inviteErrorKey = (err: unknown): string => {
  const code = err instanceof HttpErrorResponse ? err.error?.error : null;
  return code === 'seats_exhausted' ? 'org.seatsExhausted' : code === 'already_member' ? 'org.alreadyMember' : 'org.inviteFailed';
};

@Component({
  selector: 'st-organization-page',
  imports: [HelpLink, NgTemplateOutlet, Badge, Button, ConfirmSheet, EmptyState, Input, OrganizationAudit, OrganizationContract, OrganizationData, OrganizationRoles, OrganizationS3Export, OrganizationBilling, OrganizationScim, OrganizationSso, OrganizationSupport, OrganizationUsage, PremiumGate, SegmentedControl, Select, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <h1>{{ t('nav.organization') }}</h1><st-help-link view="organization" />
        <div class="row">
          @if (ws.orgs().length > 1) { <st-select [label]="t('filters.org')" [hideLabel]="true" [options]="orgOptions()" [value]="ws.org()?.id ?? ''" (valueChange)="ws.selectOrg($event)" /> }
          @if (auth.tenancy() === 'multi' && !ws.noOrg()) { <button st-button type="button" (click)="openNewOrg()">{{ t('org.new') }}</button> }
        </div>
      </div>

      @if (!ws.org()) {
        @if (ws.noOrg() && auth.tenancy() === 'multi') {
          <section class="card stack first" aria-labelledby="first-org" data-test="first-org">
            <h2 id="first-org">{{ t('org.none') }}</h2>
            <p class="muted">{{ t('org.none.create') }}</p>
            <ng-container [ngTemplateOutlet]="orgForm" />
          </section>
        } @else { <st-empty-state [title]="t('org.none')" [description]="ws.noOrg() ? t('org.none.ask') : ''" /> }
      } @else {
        @if (detail()?.deletionScheduledAt; as at) { <p class="card" role="status" data-test="deletion-notice">{{ t('org.data.deletePending', { date: i18n.date(at) }) }}</p> }
        <div class="scroll wide"><st-segmented [label]="t('nav.organization')" [options]="tabs()" [(value)]="tab" /></div>
        <st-select class="narrow" [label]="t('nav.organization')" [hideLabel]="true" [options]="tabs()" [(value)]="tab" />

        @switch (tab()) {
          @case ('members') {
            @if (!isAdmin()) {
              <st-empty-state [title]="t('org.adminOnly')" />
            } @else {
              <section class="stack">
                <div class="page-head"><h2>{{ t('org.members') }}</h2>@if (projectHere()) { <p class="muted small hint">{{ t('team.hint', { project: ws.project()!.name }) }}</p> }@if (manageMembers()) { <button st-button variant="primary" type="button" (click)="openInvite()">{{ t('org.invite') }}</button> }</div>
                @if (!manageMembers()) { <p class="muted small" role="status" data-test="members-readonly">{{ orgDenied('manage_members') }}</p> }
                @if (error()) { <p class="err" role="alert">{{ error() }} <button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></p> }
                <st-table [columns]="memberCols()" [rows]="members()" [loading]="loading()" [caption]="t('org.members')" [emptyTitle]="t('org.members.empty')" [stack]="true">
                  <ng-template #stCell let-row let-col="col">
                    @switch (col.key) {
                      @case ('member') { <strong>{{ row.name || row.email }}</strong> @if (row.name) { <span class="muted small"> {{ row.email }}</span> } }
                      @case ('role') {
                        <select class="sel" [attr.aria-label]="t('org.role')" [disabled]="!canChange(row)" [attr.aria-disabled]="roleBusy().has(row.userId) || null" [attr.aria-busy]="roleBusy().has(row.userId) || null" (change)="onRole(row, $event)">
                          @for (r of roles; track r) { <option [value]="r" [selected]="!row.customRoleId && row.role === r" [disabled]="r === 'owner' && myRole() !== 'owner'">{{ t('role.' + r) }}</option> }
                          @if (customRoles().length || row.customRoleId) {
                            <optgroup [label]="t('roles.group')">
                              @for (c of customRoles(); track c.id) { <option [value]="c.id" [selected]="row.customRoleId === c.id" [disabled]="row.role === 'owner' || (!rolesActive() && row.customRoleId !== c.id)">{{ c.name }}</option> }
                              @if (row.customRoleId && !knownRole(row.customRoleId)) { <option [value]="row.customRoleId" selected disabled>{{ t('roles.unavailable') }}</option> }
                            </optgroup>
                          }
                        </select>
                        @if (row.customRoleId && !knownRole(row.customRoleId) && rolesMissing()) { <span class="muted small block" data-test="role-inactive">{{ t('roles.inactiveMember') }}</span> }
                      }
                      @case ('project') {
                        @if (row.role === 'owner') { <span class="muted">{{ t('team.inherit') }}</span> }
                        @else {
                          <select class="sel" [attr.aria-label]="t('team.override') + ' (' + ws.project()!.name + ')'" [disabled]="!ws.can('manage_members')" (change)="setOverride(row, $any($event.target).value)">
                            <option value="" [selected]="!overrides()[row.userId]">{{ t('team.inherit') }}</option>
                            @for (r of projectRoles; track r) { <option [value]="r" [selected]="overrides()[row.userId] === r">{{ t('role.' + r) }}</option> }
                            @if (customRoles().length || customOverride(row)) {
                              <optgroup [label]="t('roles.group')">
                                @for (c of customRoles(); track c.id) { <option [value]="c.id" [selected]="overrides()[row.userId] === c.id" [disabled]="!rolesActive() && overrides()[row.userId] !== c.id">{{ c.name }}</option> }
                                @if (customOverride(row) && !knownRole(overrides()[row.userId])) { <option [value]="overrides()[row.userId]" selected disabled>{{ t('roles.unavailable') }}</option> }
                              </optgroup>
                            }
                          </select>
                        }
                      }
                      @case ('actions') { @if (canChange(row) && !(auth.tenancy() === 'multi' && row.userId === auth.user()?.id)) { <button st-button size="sm" type="button" (click)="removing.set(row)">{{ t('org.remove') }}</button> } }
                    }
                  </ng-template>
                </st-table>
              </section>

              <section class="stack">
                <h2>{{ t('org.invitations') }}</h2>
                <st-table [columns]="inviteCols()" [rows]="invitations()" [loading]="loading()" [caption]="t('org.invitations')" [emptyTitle]="t('org.invitations.empty')" [stack]="true">
                  <ng-template #stCell let-row let-col="col">
                    @switch (col.key) {
                      @case ('role') { <st-badge>{{ t('role.' + row.role) }}</st-badge> }
                      @case ('email') { {{ row.email }} }
                      @case ('expiresAt') { {{ col.value(row) }} }
                      @case ('actions') {
                        @if (manageMembers()) {
                        <span class="row tight">
                          <button st-button size="sm" type="button" (click)="resend(row)">{{ t('org.resend') }}</button>
                          <button st-button size="sm" type="button" (click)="revoking.set(row)">{{ t('org.revoke') }}</button>
                        </span>
                        }
                      }
                    }
                  </ng-template>
                </st-table>
              </section>
            }
            @if (auth.tenancy() === 'multi') {
              <section class="card stack leave">
                <h2>{{ t('org.leave') }}</h2>
                <p class="muted small">{{ t('org.leave.hint') }}</p>
                @if (leaveError()) { <p class="err" role="alert">{{ leaveError() }}</p> }
                <div class="row"><button st-button variant="danger" type="button" (click)="leaveError.set(''); leaving.set(true)">{{ t('org.leave') }}</button></div>
              </section>
            }
          }
          @case ('roles') {
            @if (!isAdmin()) { <st-empty-state [title]="t('org.adminOnly')" /> }
            @else { <st-organization-roles [orgId]="ws.org()!.id" [info]="rolesInfo()" [loading]="rolesLoading()" [failed]="rolesFailed()" [missing]="rolesMissing()" [canManage]="manageMembers()" (changed)="load()" (reload)="load()" /> }
          }
          @case ('usage') { <st-organization-usage [orgId]="ws.org()!.id" /> }
          @case ('s3') { @if (manageOrg() && canExport()) { <st-organization-s3-export [orgId]="ws.org()!.id" /> } @else { <st-empty-state [title]="blockedTitle()" [description]="isAdmin() ? orgDenied(manageOrg() ? 'export_data' : 'manage_organization') : ''" /> } }
          @case ('audit') { @if (manageOrg()) { <st-organization-audit [orgId]="ws.org()!.id" [members]="members()" [canExport]="canExport()" /> } @else { <st-empty-state [title]="blockedTitle()" [description]="isAdmin() ? orgDenied('manage_organization') : ''" /> } }
          @case ('sso') {
            @if (manageOrg()) {
              <st-organization-sso [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" />
              <st-premium-gate module="scim"><st-organization-scim [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" /></st-premium-gate>
              <!-- Module lapsed: tokens left over can still be revoked (the section shows nothing when there are none). -->
              @if (ent.locked('scim')) { <st-organization-scim [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" [lapsed]="true" /> }
            } @else { <st-empty-state [title]="blockedTitle()" [description]="isAdmin() ? orgDenied('manage_organization') : ''" /> }
          }
          @case ('plan') {
            @if (ent.state() !== 'loading' && !ent.hosted()) {
            <section class="card stack" data-test="plan-card">
              <div class="row"><h2>{{ t('org.plan') }}</h2><st-badge tone="primary">{{ detail()?.plan?.name ?? t('org.plan.default') }}</st-badge></div>
              <p class="muted small">{{ t('org.plan.hint') }}</p>
              <dl class="limits">
                @for (l of limitRows(); track l.key) { <dt>{{ t('org.limit.' + l.key) }}</dt><dd class="num">{{ l.value }}</dd> }
              </dl>
            </section>
            }
            <st-organization-billing [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" />
          }
          @case ('data') {
            @if (myRole() === 'owner') { <st-organization-data [orgId]="ws.org()!.id" [orgName]="ws.org()!.name" (changed)="load()" /> }
            @else { <st-empty-state [title]="t('org.data.ownerOnly')" /> }
          }
          @case ('privacy') {
            @if (auth.tenancy() !== 'multi') { <st-empty-state [title]="t('org.privacy.selfHosted')" /> }
            @else if (manageOrg()) {
              <st-organization-contract [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" />
              <st-organization-support [orgId]="ws.org()!.id" [owner]="myRole() === 'owner'" />
            } @else { <st-empty-state [title]="blockedTitle()" [description]="isAdmin() ? orgDenied('manage_organization') : ''" /> }
          }
        }
      }
    </div>

    <st-sheet [(open)]="inviting" [title]="t('org.invite')">
      <form class="stack" (submit)="invite($event)" novalidate>
        <st-input [label]="t('auth.email')" type="email" [required]="true" [(value)]="email" [error]="emailError()" />
        <st-select [label]="t('org.role')" [options]="roleOptions()" [(value)]="inviteRole" />
        <p class="muted small">{{ t('org.inviteHint') }}</p>
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('org.invite.send') }}</button></div>
      </form>
    </st-sheet>

    <st-sheet [open]="!!link()" (openChange)="$event || link.set(null)" [title]="t('org.link.title')">
      @if (link(); as l) {
        <p class="small">{{ t('org.link.hint', { email: l.email }) }}</p>
        <pre class="code" tabindex="0" data-testid="invitation-link">{{ l.url }}</pre>
      }
      <ng-container sheet-actions><button st-button variant="primary" type="button" (click)="toasts.copy(link()?.url ?? '', 'org.link.copied')">{{ t('org.link.copy') }}</button></ng-container>
    </st-sheet>

    <ng-template #orgForm>
      <form class="stack" (submit)="createOrg($event)" novalidate>
        <st-input [label]="t('projects.name')" [required]="true" [(value)]="orgName" [error]="nameError()" />
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('org.create') }}</button></div>
      </form>
    </ng-template>
    <st-sheet [(open)]="newOrg" [title]="t('org.new')"><ng-container [ngTemplateOutlet]="orgForm" /></st-sheet>

    <st-confirm-sheet [open]="!!removing()" (openChange)="$event || removing.set(null)" [title]="t('org.remove')" [message]="t('org.removeConfirm', { email: removing()?.email ?? '' })"
      [danger]="true" [confirmLabel]="t('org.remove')" (confirmed)="remove()" />
    <st-confirm-sheet [open]="leaving()" (openChange)="$event || leaving.set(false)" [title]="t('org.leave')" [message]="t('org.leave.confirm', { name: ws.org()?.name ?? '' })"
      [danger]="true" [confirmLabel]="t('org.leave')" (confirmed)="leave()" />
    <st-confirm-sheet [open]="!!revoking()" (openChange)="$event || revoking.set(null)" [title]="t('org.revoke')" [message]="t('org.revokeConfirm', { email: revoking()?.email ?? '' })"
      [danger]="true" [confirmLabel]="t('org.revoke')" (confirmed)="revoke()" />
  `,
  styles: `
    .first { max-width: 40rem; justify-self: center; width: 100%; }
    .code { margin: var(--sp-3) 0 0; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }
    .scroll { overflow-x: auto; } .card { min-width: 0; }
    /* Nine sections do not fit a phone or a narrow tablet: a list names them all, where a strip would hide most of them. */
    .wide st-segmented { grid-auto-columns: auto; } /* columns sized to their labels: equal ones pushed "Plan" out of a 1440px screen in English */
    .narrow { display: none; } @media (max-width: 900px) { .wide { display: none; } .narrow { display: block; justify-self: stretch; } }
    .err { color: var(--danger-text); } .tight { gap: var(--sp-1); flex-wrap: nowrap; }
    .sel { min-height: var(--hit); padding: 0 var(--sp-2); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    .sel:disabled, .sel[aria-busy=true] { opacity: .6; } .block { display: block; margin-top: var(--sp-1); max-width: 32ch; }
    /* the hint gets its own line under the title and the button instead of a squeezed middle column */
    .hint { flex: 1 1 100%; order: 3; margin: 0; }
    .limits { display: grid; grid-template-columns: 1fr auto; gap: var(--sp-2) var(--sp-5); margin: 0; } dd { margin: 0; text-align: right; } dt { color: var(--text-2); }
  `,
})
export class OrganizationPage {
  protected readonly ws = inject(Workspace);
  protected readonly auth = inject(Auth);
  private readonly api = inject(OrganizationApi);
  private readonly contract = inject(ContractStatusStore);
  protected readonly ent = inject(Entitlements);
  private readonly authApi = inject(AuthApi);
  private readonly settingsApi = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly roles = ROLES;
  protected readonly projectRoles: ProjectMember['role'][] = ['admin', 'member', 'viewer'];
  /** Per-project role overrides of the selected project (FR-PRJ-07), by user id. Owners keep their organization role. */
  /** Per-project assignment of each member on the selected project, by user id: a built-in role, or the id of a custom role. */
  protected readonly overrides = signal<Record<string, string>>({});
  protected readonly projectHere = computed(() => { const p = this.ws.project(); return !!p && p.organizationId === this.ws.org()?.id; });
  // Back from Stripe Checkout (?billing=…): open the Plan tab, whose billing card confirms the outcome.
  protected readonly tab = signal(initialTab(inject(ActivatedRoute).snapshot.queryParamMap));
  protected readonly members = signal<Member[]>([]);
  /**
   * Members whose role change is in flight: their select is marked busy (aria-disabled, not `disabled`: a focused select that gets `disabled`
   * loses the keyboard focus) and further changes are ignored, so two quick changes cannot cross each other.
   */
  protected readonly roleBusy = signal<ReadonlySet<string>>(new Set());
  /** The role each in-flight change is heading to (shown optimistically), so a reload triggered by another failure does not wipe it. */
  private readonly pendingRoles = new Map<string, Pick<Member, 'role' | 'customRoleId'>>();
  protected readonly invitations = signal<Invitation[]>([]);
  protected readonly detail = signal<OrgDetail | null>(null);
  /** What the server really applies (plan allowance, hosted offer, self-hosted: no cap): the plan row of `detail` alone can differ from it. */
  protected readonly effectiveLimits = signal<Limits | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly inviting = signal(false);
  /** Invitation link to pass on by hand (instance without a mail server). */
  protected readonly link = signal<{ email: string; url: string } | null>(null);
  protected readonly newOrg = signal(false);
  protected readonly removing = signal<Member | null>(null);
  protected readonly leaving = signal(false);
  protected readonly leaveError = signal('');
  protected readonly revoking = signal<Invitation | null>(null);
  protected readonly email = signal('');
  protected readonly orgName = signal('');
  protected readonly emailError = signal('');
  /** Own signal: sharing emailError showed an invitation failure under the name of the next organization to create. */
  protected readonly nameError = signal('');
  protected readonly inviteRole = signal<string>('member');

  protected readonly myRole = computed(() => this.ws.org()?.role);
  protected readonly isAdmin = computed(() => this.myRole() === 'owner' || this.myRole() === 'admin');
  /** Owner, or admin without a custom role (no custom role keeps member management). */
  protected readonly manageMembers = computed(() => this.isAdmin() && this.ws.orgCan('manage_members'));
  protected readonly manageOrg = computed(() => this.isAdmin() && this.ws.orgCan('manage_organization'));
  /** Sending data out (the S3 export, the audit log files) needs its own capability, which a custom role can take away. */
  protected readonly canExport = computed(() => this.ws.orgCan('export_data'));
  protected readonly blockedTitle = computed(() => this.t(this.isAdmin() ? 'capability.title' : 'org.adminOnly'));
  protected orgDenied(cap: Capability): string { return deniedText(this.t, this.ws.org()?.restriction ?? null, cap); }
  /** Custom roles of the organization (module custom_roles), for the role selects and the Roles tab. */
  protected readonly rolesInfo = signal<CustomRolesInfo | null>(null);
  protected readonly rolesLoading = signal(false);
  protected readonly rolesFailed = signal(false);
  /** The commercial edition is not loaded: stored custom roles cannot be read, their members act as viewers (strict fallback). */
  protected readonly rolesMissing = signal(false);
  protected readonly customRoles = computed(() => this.rolesInfo()?.roles ?? []);
  protected readonly rolesActive = computed(() => !!this.rolesInfo()?.moduleActive);
  protected knownRole(id: string | null | undefined): boolean { return !!id && this.customRoles().some((c) => c.id === id); }
  protected customOverride(m: Member): boolean { const v = this.overrides()[m.userId]; return !!v && !isBuiltIn(v); }
  protected readonly orgOptions = computed(() => this.ws.orgs().map((o) => ({ value: o.id, label: o.name })));
  protected readonly roleOptions = computed(() => ROLES.filter((r) => r !== 'owner' || this.myRole() === 'owner').map((r) => ({ value: r, label: this.t('role.' + r) })));
  protected readonly tabs = computed(() => ['members', 'roles', 'usage', 'audit', 's3', 'sso', 'plan', ...(this.auth.tenancy() === 'multi' ? ['privacy'] : []), 'data'].map((v) => ({ value: v, label: this.t('org.tab.' + v) })));
  protected readonly memberCols = computed<Column<Member>[]>(() => [
    { key: 'member', label: this.t('team.member') }, { key: 'role', label: this.t('org.role') },
    ...(this.projectHere() ? [{ key: 'project', label: this.t('team.override') }] : []), { key: 'actions', label: '' },
  ]);
  protected readonly inviteCols = computed<Column<Invitation>[]>(() => [
    { key: 'email', label: this.t('auth.email') }, { key: 'role', label: this.t('org.role') },
    { key: 'expiresAt', label: this.t('org.expires'), value: (i) => this.i18n.date(i.expiresAt) }, { key: 'actions', label: '' },
  ]);
  protected readonly limitRows = computed(() => {
    const l = this.effectiveLimits() ?? this.detail()?.plan?.limits ?? {};
    const keys = ['projects', 'events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month', 'ingest_rps'] as const;
    return keys.map((key) => ({ key, value: l[key] === undefined ? this.t('org.usage.noLimit') : key === 'replay_bytes_per_month' ? formatBytes(this.i18n.lang(), l[key]!) : this.i18n.number(l[key]!) }));
  });

  constructor() {
    // A "premium module" card links here (?tab=plan) while this page is already open: the route is reused, so follow the parameter, then drop it
    // (the next click on that link must work again after the user switched tabs).
    const router = inject(Router);
    router.events.pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed()).subscribe(() => {
      const tab = router.parseUrl(router.url).queryParams['tab'];
      if (tab !== 'plan' && tab !== 'usage' && tab !== 'privacy') return;
      this.tab.set(tab);
      void router.navigate([], { queryParams: { tab: null }, queryParamsHandling: 'merge', replaceUrl: true });
    });
    effect(() => { const o = this.ws.org(); if (o) untracked(() => void this.load()); });
    effect(() => { const p = this.projectHere() && this.isAdmin() ? this.ws.project()!.id : null; untracked(() => void this.loadOverrides(p)); });
  }

  private async loadOverrides(project: string | null): Promise<void> {
    this.overrides.set({});
    if (!project) return;
    try {
      const list = await firstValueFrom(this.settingsApi.members(project));
      if (this.ws.project()?.id === project) this.overrides.set(Object.fromEntries(list.map((m) => [m.userId, m.customRoleId ?? m.role])));
    } catch { /* the column then shows "inherit"; saving still reports its own error */ }
  }

  /** '' goes back to the organization role, a built-in role sets a project role, anything else is a custom role on this project. */
  protected async setOverride(m: Member, value: string): Promise<void> {
    const p = this.ws.project();
    if (!p) return;
    const before = this.overrides();
    const next = { ...before }; if (value) next[m.userId] = value; else delete next[m.userId];
    this.overrides.set(next); // optimistic
    try {
      await firstValueFrom(this.overrideRequest(p.id, m.userId, value));
      this.toasts.show(this.t('settings.saved'), 'success');
      if (value && !isBuiltIn(value)) void this.loadRoles(); // usage counts
    } catch (err) { this.overrides.set(before); this.toasts.show(this.t(value && !isBuiltIn(value) ? roleErrorKey(err) : 'settings.saveFailed'), 'error'); }
  }

  /** Empty: back to the organization role; a built-in role; else the id of a custom role. */
  private overrideRequest(projectId: string, userId: string, value: string): Observable<unknown> {
    if (!value) return this.settingsApi.removeMember(projectId, userId);
    if (isBuiltIn(value)) return this.settingsApi.setMember(projectId, userId, value as ProjectMember['role']);
    return this.settingsApi.setMemberCustomRole(projectId, userId, value);
  }

  protected canChange(m: Member): boolean { return this.manageMembers() && (m.role !== 'owner' || this.myRole() === 'owner'); }

  protected async load(): Promise<void> {
    const o = this.ws.org();
    if (!o) return;
    this.loading.set(true); this.error.set('');
    const stale = () => this.ws.org()?.id !== o.id;
    try {
      firstValueFrom(this.api.get(o.id)).then((d) => { if (!stale()) this.detail.set(d); }, () => { if (!stale()) this.detail.set(null); });
      void this.loadLimits(o.id, stale);
      if (this.isAdmin()) {
        void this.loadRoles();
        // Invitations need member management, which a custom role never keeps: without it the list is not asked for.
        const [m, i] = await Promise.all([firstValueFrom(this.api.members(o.id)), this.manageMembers() ? firstValueFrom(this.api.invitations(o.id)) : Promise.resolve([] as Invitation[])]);
        if (!stale()) { this.members.set(m); this.invitations.set(i); }
      }
    } catch { if (!stale()) this.error.set(this.t('keys.loadFailed')); } finally { if (!stale()) this.loading.set(false); }
  }

  /** Custom roles: a 404 means the commercial edition is not there (the module cannot exist), anything else a failed read. */
  private async loadRoles(): Promise<void> {
    const o = this.ws.org();
    if (!o) return;
    this.rolesLoading.set(true); this.rolesFailed.set(false);
    try {
      const info = await firstValueFrom(this.api.customRoles(o.id));
      if (this.ws.org()?.id === o.id) { this.rolesInfo.set(info); this.rolesMissing.set(false); }
    } catch (err) {
      if (this.ws.org()?.id !== o.id) return;
      this.rolesInfo.set(null);
      if (err instanceof HttpErrorResponse && err.status === 404) this.rolesMissing.set(true); else this.rolesFailed.set(true);
    } finally { if (this.ws.org()?.id === o.id) this.rolesLoading.set(false); }
  }

  /** The limits the server really applies; without them the page falls back on the plan row. */
  private async loadLimits(id: string, stale: () => boolean): Promise<void> {
    this.effectiveLimits.set(null);
    try { const u = await firstValueFrom(this.api.usage(id)); if (!stale()) this.effectiveLimits.set(u.limits ?? null); } catch { /* the plan row stays */ }
  }

  protected openNewOrg(): void { this.orgName.set(''); this.nameError.set(''); this.newOrg.set(true); }
  protected openInvite(): void { this.email.set(''); this.emailError.set(''); this.inviteRole.set('member'); this.inviting.set(true); }

  protected async invite(e: Event): Promise<void> {
    e.preventDefault();
    const o = this.ws.org();
    if (!o || this.busy()) return;
    if (!EMAIL.test(this.email().trim())) { this.emailError.set(this.t('org.emailInvalid')); return; }
    this.busy.set(true);
    try {
      const out = await firstValueFrom(this.api.invite(o.id, this.email().trim(), this.inviteRole() as Role));
      this.inviting.set(false); this.sent(this.email().trim(), out.link, 'org.invited'); await this.load();
    } catch (err) { this.emailError.set(this.inviteError(err)); } finally { this.busy.set(false); }
  }

  protected async resend(i: Invitation): Promise<void> {
    const o = this.ws.org();
    if (!o) return;
    try { const out = await firstValueFrom(this.api.resendInvitation(o.id, i.id)); this.sent(i.email, out?.link, 'org.resent'); await this.load(); }
    catch (err) { this.toasts.show(this.inviteError(err), 'error'); }
  }

  private sent(email: string, url: string | undefined, okKey: string): void {
    if (url) this.link.set({ email, url }); else this.toasts.show(this.t(okKey), 'success');
  }

  /** Why a member change was refused: the last owner cannot leave (409), only an owner touches ownership (403), anything else is generic. */
  private memberError(err: unknown, fallback: string): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 409) return this.t('org.lastOwner');
      if (err.status === 403 && /owner/i.test(String(err.error?.message ?? ''))) return this.t('org.ownerOnly');
    }
    return this.t(fallback);
  }

  /** No seat left on the Enterprise plan (402 seats_exhausted): say so, the generic failure would hide why. */
  private inviteError(err: unknown): string { return this.t(inviteErrorKey(err)); }

  protected async revoke(): Promise<void> {
    const o = this.ws.org(), i = this.revoking();
    if (!o || !i) return;
    try { await firstValueFrom(this.api.revokeInvitation(o.id, i.id)); this.invitations.update((a) => a.filter((x) => x.id !== i.id)); this.toasts.show(this.t('org.revoked'), 'success'); }
    catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); }
  }

  /** Change event of a role select: while that member's change is in flight the choice is refused and the select shows the role again. */
  protected onRole(m: Member, e: Event): void {
    const sel = e.target as HTMLSelectElement;
    if (this.roleBusy().has(m.userId)) { sel.value = m.customRoleId ?? m.role; return; }
    void this.setRole(m, sel.value);
  }

  protected async setRole(m: Member, role: string): Promise<void> {
    const o = this.ws.org();
    if (!o || this.roleBusy().has(m.userId)) return;
    // A built-in role replaces any custom role (the server clears it); a custom role sets its base as the built-in role.
    const custom = isBuiltIn(role) ? null : this.customRoles().find((c) => c.id === role) ?? null;
    if (!isBuiltIn(role) && !custom) return;
    const target = custom ? { role: custom.baseRole as Role, customRoleId: custom.id } : { role: role as Role, customRoleId: null };
    this.markRoleBusy(m.userId, true);
    this.pendingRoles.set(m.userId, target);
    this.patchMember(m.userId, target); // optimistic
    try {
      await firstValueFrom(custom ? this.api.assignCustomRole(o.id, m.userId, custom.id) : this.api.setRole(o.id, m.userId, role as Role));
      this.toasts.show(this.t('settings.saved'), 'success');
      if (custom || m.customRoleId) void this.loadRoles(); // usage counts
    }
    catch (err) {
      this.pendingRoles.delete(m.userId);
      this.toasts.show(custom ? this.t(roleErrorKey(err)) : this.memberError(err, 'org.roleFailed'), 'error');
      await this.reloadAfterRoleFailure(o.id, m);
    } finally { this.pendingRoles.delete(m.userId); this.markRoleBusy(m.userId, false); }
  }

  private markRoleBusy(userId: string, on: boolean): void {
    this.roleBusy.update((s) => {
      const n = new Set(s);
      if (on) n.add(userId);
      else n.delete(userId);
      return n;
    });
  }

  private patchMember(userId: string, v: Pick<Member, 'role' | 'customRoleId'>): void {
    this.members.update((a) => a.map((x) => (x.userId === userId ? { ...x, ...v } : x)));
  }

  /**
   * After a failed role change, what the server holds is the truth: reload it rather than restore a snapshot. Changes of other members
   * still in flight are shown as they were chosen (their own outcome comes later). If even that fails, put this row's role back. Nothing
   * is touched once another organization is open.
   */
  private async reloadAfterRoleFailure(orgId: string, m: Member): Promise<void> {
    const stale = () => this.ws.org()?.id !== orgId;
    if (stale()) return;
    try {
      const list = await firstValueFrom(this.api.members(orgId));
      if (!stale()) this.members.set(list.map((x) => { const r = this.pendingRoles.get(x.userId); return r ? { ...x, ...r } : x; }));
    }
    catch { if (!stale()) this.patchMember(m.userId, { role: m.role, customRoleId: m.customRoleId ?? null }); }
  }

  protected async remove(): Promise<void> {
    const o = this.ws.org(), m = this.removing();
    if (!o || !m) return;
    try { await firstValueFrom(this.api.removeMember(o.id, m.userId)); this.members.update((a) => a.filter((x) => x.userId !== m.userId)); this.toasts.show(this.t('org.removed'), 'success'); }
    catch (err) { this.toasts.show(this.memberError(err, 'org.removeFailed'), 'error'); }
  }

  protected async leave(): Promise<void> {
    const o = this.ws.org();
    if (!o || this.busy()) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.leave(o.id));
      this.leaving.set(false);
      this.toasts.show(this.t('org.leave.done'), 'success');
      // The server moved the session to another organization; reload the list and the session, then the selection effect follows.
      this.auth.setMe(await firstValueFrom(this.authApi.me()));
      await this.ws.left(o.id, this.auth.sessionOrg());
    } catch (err) {
      this.leaving.set(false);
      this.leaveError.set(this.t(err instanceof HttpErrorResponse && err.status === 409 ? 'org.leave.lastOwner' : 'org.leave.failed'));
    } finally { this.busy.set(false); }
  }

  protected async createOrg(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    if (nameProblem(this.t, this.orgName())) { this.nameError.set(nameProblem(this.t, this.orgName())); return; }
    this.busy.set(true);
    try {
      const org = await firstValueFrom(this.api.create(this.orgName().trim()));
      await this.ws.refresh(); this.newOrg.set(false); this.orgName.set('');
      // refresh() swallows its own errors: selecting an organization the list does not know would leave the page on no organization at all.
      if (!this.ws.orgs().some((o) => o.id === org.id)) { this.toasts.show(this.t('org.created.stale'), 'error'); return; }
      this.ws.selectOrg(org.id);
      this.toasts.show(this.t('org.created'), 'success');
      // Its first project needs the contract: an owner reads and accepts it now.
      if ((await this.contract.load(org.id))?.firstProject) this.tab.set('privacy');
    } catch { this.nameError.set(this.t('org.createFailed')); } finally { this.busy.set(false); }
  }
}
