import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Input, Skeleton, Toasts } from '../../ui';
import { Entitlements } from './entitlements';
import { OrganizationApi, SsoDomain, SsoState } from './organization.api';

export type SsoAction = 'save' | 'add' | 'verify' | 'enforce' | 'remove';

/** Maps a refused SSO call to a message key: what went wrong depends on the call that was made. */
export const ssoErrorKey = (e: unknown, action: SsoAction): string => {
  const status = e instanceof HttpErrorResponse ? e.status : 0;
  if (status === 402) return 'org.sso.moduleRequired';
  if (status === 403) return 'org.sso.forbidden';
  if (status === 400) return action === 'save' ? 'org.sso.invalidConnection' : 'org.sso.invalidDomain';
  if (status === 409) return action === 'enforce' ? 'org.sso.enforceNeeds' : 'org.sso.domainTaken';
  if (status === 422 && action === 'verify') return 'org.sso.txtMissing';
  if (status === 404) return 'org.sso.gone';
  return 'org.sso.failed';
};

/** Organization > SSO (FR-ORG-09): the OIDC connection and the DNS-verified domains. Admins read, owners change. */
@Component({
  selector: 'st-organization-sso',
  imports: [Badge, Button, ConfirmSheet, EmptyState, Input, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (unavailable()) {
      <section class="card stack" role="region" [attr.aria-label]="t('premium.module.sso')" data-test="sso-unavailable">
        <div class="row"><st-badge tone="primary">{{ t('premium.badge') }}</st-badge><h2>{{ t('premium.module.sso') }}</h2></div>
        <p class="muted">{{ t('premium.module.sso.hint') }}</p>
        <p><a class="cta" [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a></p>
      </section>
    } @else if (failed()) {
      <st-empty-state [title]="t('org.sso.loadFailed')" />
    } @else {
      <st-skeleton [loading]="!state()" [lines]="6">
        @if (state(); as s) {
          @if (locked()) {
            <p class="card muted" role="status" data-test="sso-inactive">{{ t('org.sso.inactive') }} <a [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a></p>
          }
          @if (!owner()) { <p class="muted small" role="status">{{ t('org.sso.ownerOnly') }}</p> }

          <section class="stack card">
            <h2>{{ t('org.sso.title') }}</h2>
            <p class="muted small">{{ t('org.sso.hint') }}</p>
            @if (s.redirectUri) {
              <p class="small">{{ t('org.sso.redirect') }}
                <code data-test="redirect-uri">{{ s.redirectUri }}</code>
                <button st-button size="sm" type="button" (click)="toasts.copy(s.redirectUri, 'org.sso.copied')">{{ t('org.sso.copy') }}</button></p>
            }
            <form class="stack" (submit)="save($event)" novalidate>
              <st-input [label]="t('org.sso.issuer')" type="url" placeholder="https://id.example.com" [required]="true" [(value)]="issuer" [error]="issuerError()" />
              <st-input [label]="t('org.sso.clientId')" [required]="true" [(value)]="clientId" [error]="clientIdError()" />
              <st-input [label]="t('org.sso.clientSecret')" type="password" autocomplete="new-password" [placeholder]="s.connection?.hasSecret ? t('org.sso.secretKept') : ''" [required]="!s.connection" [(value)]="clientSecret" [error]="secretError()" />
              <label class="row"><input type="checkbox" [checked]="enabled()" (change)="enabled.set($any($event.target).checked)" /> {{ t('org.sso.enabled') }}</label>
              @if (formError()) { <p class="err" role="alert">{{ formError() }}</p> }
              <div class="row">
                <button st-button variant="primary" type="submit" [loading]="busy() === 'save'" [disabled]="!owner() || locked() || (!!busy() && busy() !== 'save')">{{ t('org.sso.save') }}</button>
                @if (s.connection) { <button st-button variant="danger" type="button" [disabled]="!owner() || !!busy()" (click)="removing.set(true)">{{ t('org.sso.remove') }}</button> }
              </div>
            </form>
          </section>

          <section class="stack card">
            <h2>{{ t('org.sso.domains') }}</h2>
            <p class="muted small">{{ t('org.sso.domainsHint') }}</p>
            @for (d of s.domains; track d.domain) {
              <div class="domain stack" data-test="domain-row" [attr.data-domain]="d.domain">
                <div class="row">
                  <strong>{{ d.domain }}</strong>
                  <st-badge [tone]="d.verified ? 'success' : 'neutral'">{{ d.verified ? t('org.sso.verified') : t('org.sso.pending') }}</st-badge>
                  @if (d.ssoEnforced) { <st-badge tone="primary">{{ t('org.sso.enforced') }}</st-badge> }
                </div>
                @if (!d.verified && d.dnsRecord; as r) {
                  <p class="small">{{ t('org.sso.dnsHint') }}</p>
                  <dl class="dns small">
                    <dt>{{ t('org.sso.dnsType') }}</dt><dd><code>{{ r.type }}</code></dd>
                    <dt>{{ t('org.sso.dnsName') }}</dt><dd><code>{{ r.name }}</code> <button st-button size="sm" type="button" (click)="toasts.copy(r.name, 'org.sso.copied')">{{ t('org.sso.copy') }}</button></dd>
                    <dt>{{ t('org.sso.dnsValue') }}</dt><dd><code>{{ r.value }}</code> <button st-button size="sm" type="button" (click)="toasts.copy(r.value, 'org.sso.copied')">{{ t('org.sso.copy') }}</button></dd>
                  </dl>
                }
                <div class="row">
                  @if (!d.verified) {
                    <button st-button variant="primary" size="sm" type="button" [loading]="busy() === 'verify:' + d.domain" [disabled]="!owner() || locked() || (!!busy() && busy() !== 'verify:' + d.domain)" (click)="verify(d)">{{ t('org.sso.verify') }}</button>
                  } @else if (d.ssoEnforced) {
                    <button st-button size="sm" type="button" [disabled]="!owner() || !!busy()" (click)="enforce(d, false)">{{ t('org.sso.unenforce') }}</button>
                  } @else {
                    <button st-button size="sm" type="button" [disabled]="!owner() || locked() || !!busy() || !s.connection?.enabled" (click)="enforcing.set(d)">{{ t('org.sso.enforce') }}</button>
                  }
                  <button st-button size="sm" variant="danger" type="button" [disabled]="!owner() || !!busy()" (click)="removingDomain.set(d)">{{ t('org.sso.removeDomain') }}</button>
                </div>
              </div>
            } @empty {
              <p class="muted small">{{ t('org.sso.domains.empty') }}</p>
            }
            <form class="row add" (submit)="addDomain($event)" novalidate>
              <st-input [label]="t('org.sso.domain')" placeholder="acme.com" [(value)]="domain" [error]="domainError()" />
              <button st-button variant="primary" type="submit" [loading]="busy() === 'add'" [disabled]="!owner() || locked() || (!!busy() && busy() !== 'add')">{{ t('org.sso.addDomain') }}</button>
            </form>
          </section>
        }
      </st-skeleton>
    }
    <st-confirm-sheet [(open)]="removing" [title]="t('org.sso.remove')" [message]="t('org.sso.removeConfirm')" [confirmLabel]="t('org.sso.remove')" [danger]="true" (confirmed)="remove()" />
    <st-confirm-sheet [open]="!!removingDomain()" (openChange)="$event || removingDomain.set(null)" [title]="t('org.sso.removeDomain')" [message]="t('org.sso.removeDomainConfirm', { domain: removingDomain()?.domain ?? '' })"
      [confirmLabel]="t('org.sso.removeDomain')" [danger]="true" (confirmed)="removeDomain()" />
    <st-confirm-sheet [open]="!!enforcing()" (openChange)="$event || enforcing.set(null)" [title]="t('org.sso.enforce')" [message]="t('org.sso.enforceConfirm', { domain: enforcing()?.domain ?? '' })"
      [confirmLabel]="t('org.sso.enforce')" [danger]="true" (confirmed)="enforce(enforcing()!, true)" />
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); }
    .card { max-width: 48rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .err { color: var(--danger-text); }
    .domain { padding-top: var(--sp-3); border-top: 1px solid var(--border); } code { overflow-wrap: anywhere; }
    .dns { display: grid; grid-template-columns: max-content 1fr; gap: var(--sp-1) var(--sp-4); margin: 0; } dd { margin: 0; min-width: 0; } dt { color: var(--text-2); }
    .add { align-items: end; } .add st-input { flex: 1 1 14rem; }
  `,
})
export class OrganizationSso {
  readonly orgId = input.required<string>();
  /** Only owners change the configuration (the server says so too); admins can read it. */
  readonly owner = input(false);
  private readonly api = inject(OrganizationApi);
  private readonly ent = inject(Entitlements);
  protected readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly state = signal<SsoState | null>(null);
  protected readonly failed = signal(false);
  /** The server has no SSO for this organization: the module is not part of the edition (route absent, 404) or of the plan (402). */
  protected readonly unavailable = signal(false);
  /** Without the module SSO keeps working as configured; the setup actions are off. Reading, removing and switching enforcement off stay open (like the server). */
  protected readonly locked = computed(() => this.state()?.moduleActive === false || this.ent.locked('sso'));
  protected readonly issuer = signal('');
  protected readonly clientId = signal('');
  protected readonly clientSecret = signal('');
  protected readonly enabled = signal(true);
  protected readonly domain = signal('');
  protected readonly issuerError = signal('');
  protected readonly clientIdError = signal('');
  protected readonly secretError = signal('');
  protected readonly formError = signal('');
  protected readonly domainError = signal('');
  /** The call in flight ('save', 'add', 'verify:<domain>', ...): one at a time, so two clicks cannot cross. */
  protected readonly busy = signal('');
  protected readonly removing = signal(false);
  protected readonly removingDomain = signal<SsoDomain | null>(null);
  protected readonly enforcing = signal<SsoDomain | null>(null);

  constructor() {
    effect(() => {
      const id = this.orgId();
      // Another organization: drafts, errors, in-flight state and open confirmations belonged to the previous one.
      untracked(() => {
        this.clientSecret.set(''); this.domain.set(''); this.busy.set(''); this.clearErrors();
        this.removing.set(false); this.removingDomain.set(null); this.enforcing.set(null);
        void this.load(id);
      });
    });
  }

  private current(id: string): boolean { return this.orgId() === id; }
  private clearErrors(): void { this.issuerError.set(''); this.clientIdError.set(''); this.secretError.set(''); this.formError.set(''); this.domainError.set(''); }

  private async load(id: string, keepForm = false): Promise<void> {
    if (!keepForm) { this.state.set(null); this.failed.set(false); this.unavailable.set(false); }
    try {
      const s = await firstValueFrom(this.api.sso(id));
      if (!this.current(id)) return;
      // Nothing was ever set up: "SSO keeps working as configured" would be wrong, the plan simply does not include it.
      if (s.moduleActive === false && !s.connection && !s.domains.length) { this.unavailable.set(true); return; }
      this.state.set(s);
      if (!keepForm) { this.issuer.set(s.connection?.issuer ?? ''); this.clientId.set(s.connection?.clientId ?? ''); this.enabled.set(s.connection?.enabled ?? true); }
    } catch (e) {
      if (!this.current(id) || keepForm) return;
      if (e instanceof HttpErrorResponse && (e.status === 404 || e.status === 402)) this.unavailable.set(true);
      else this.failed.set(true);
    }
  }

  /** Runs one mutation under the single-flight guard. True when it went through; false when it failed (message shown) or another call was in flight. */
  private async run(key: string, action: SsoAction, call: (id: string) => Promise<unknown>, onError?: (message: string) => void): Promise<boolean> {
    const id = this.orgId();
    if (this.busy()) return false;
    this.busy.set(key);
    try { await call(id); return true; }
    catch (e) { const k = ssoErrorKey(e, action); if (this.current(id)) { if (onError) onError(this.t(k)); else this.toasts.show(this.t(k), 'error'); } return false; }
    finally { this.busy.set(''); }
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.clearErrors();
    const issuer = this.issuer().trim(), clientId = this.clientId().trim(), secret = this.clientSecret().trim();
    if (!issuer) this.issuerError.set(this.t('auth.required'));
    else if (!/^https:\/\//i.test(issuer)) this.issuerError.set(this.t('org.sso.issuerHttps'));
    if (!clientId) this.clientIdError.set(this.t('auth.required'));
    if (!this.state()?.connection && !secret) this.secretError.set(this.t('auth.required'));
    if (this.issuerError() || this.clientIdError() || this.secretError()) return;
    const id = this.orgId();
    const r = await this.run('save', 'save', (o) => firstValueFrom(this.api.setSso(o, { issuer, clientId, enabled: this.enabled(), ...(secret ? { clientSecret: secret } : {}) })), (m) => this.formError.set(m));
    if (!r || !this.current(id)) return;
    this.clientSecret.set('');
    this.toasts.show(this.t('org.sso.saved'), 'success');
    await this.load(id);
  }

  protected async remove(): Promise<void> {
    const id = this.orgId();
    if (!(await this.run('remove', 'remove', (o) => firstValueFrom(this.api.removeSso(o))))) return;
    if (!this.current(id)) return;
    this.toasts.show(this.t('org.sso.removed'), 'success');
    await this.load(id);
  }

  protected async addDomain(e: Event): Promise<void> {
    e.preventDefault();
    const d = this.domain().trim().toLowerCase();
    if (this.busy()) return;
    this.domainError.set('');
    if (!d) { this.domainError.set(this.t('auth.required')); return; }
    const id = this.orgId();
    const r = await this.run('add', 'add', (o) => firstValueFrom(this.api.addSsoDomain(o, d)), (m) => this.domainError.set(m));
    if (!r || !this.current(id)) return;
    this.domain.set('');
    await this.load(id, true);
  }

  protected async verify(d: SsoDomain): Promise<void> {
    const id = this.orgId();
    const r = await this.run('verify:' + d.domain, 'verify', (o) => firstValueFrom(this.api.verifySsoDomain(o, d.domain)));
    if (!r || !this.current(id)) return;
    this.toasts.show(this.t('org.sso.domainVerified', { domain: d.domain }), 'success');
    await this.load(id, true);
  }

  protected async enforce(d: SsoDomain, on: boolean): Promise<void> {
    const id = this.orgId();
    const r = await this.run('enforce:' + d.domain, 'enforce', (o) => firstValueFrom(this.api.enforceSsoDomain(o, d.domain, on)));
    if (!r || !this.current(id)) return;
    this.toasts.show(this.t(on ? 'org.sso.enforcedOn' : 'org.sso.enforcedOff', { domain: d.domain }), 'success');
    await this.load(id, true);
  }

  protected async removeDomain(): Promise<void> {
    const d = this.removingDomain(), id = this.orgId();
    if (!d) return;
    if (!(await this.run('removeDomain:' + d.domain, 'remove', (o) => firstValueFrom(this.api.removeSsoDomain(o, d.domain))))) return;
    if (this.current(id)) await this.load(id, true);
  }
}
