import { ChangeDetectionStrategy, Component, type OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Skeleton, Toasts } from '../../ui';
import { AdminApi, AdminCustomDomain, AdminCustomDomains } from './admin.api';
import { errorText } from './admin-common';

const OPERATOR_ERRORS = new Set(['still_routed', 'still_in_dokploy', 'not_removed', 'not_verified', 'no_compose']);
const REASONS = new Set(['cname_missing', 'cname_elsewhere', 'a_elsewhere', 'txt_missing', 'txt_mismatch', 'dns_timeout', 'module_required', 'hostname_taken', 'dokploy_unreachable', 'dokploy_rejected', 'https_failed']);

/** What needs the operator: a verified domain to add in the proxy by hand, or a removed one to take out of it. */
export function todo(v: AdminCustomDomains): { add: AdminCustomDomain[]; drop: AdminCustomDomain[] } {
  return {
    add: v.domains.filter((d) => d.status === 'waiting_operator' || (v.mode === 'manual' && d.status === 'error' && !!d.verifiedAt && d.lastError === 'https_failed')),
    drop: v.domains.filter((d) => d.status === 'removed' && (v.mode === 'manual' || d.inDokploy)),
  };
}

/**
 * Administration > Domains: the customer tracking domains of the instance (module custom_domain). With Dokploy's API set up the server
 * registers them itself; without it the operator adds each verified host in Dokploy's Domains tab, then marks it active here.
 */
@Component({
  selector: 'st-admin-domains',
  imports: [Badge, Button, ConfirmSheet, EmptyState, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <st-empty-state [title]="error()"><button st-button type="button" (click)="load()">{{ t('admin.dom.retry') }}</button></st-empty-state>
    } @else {
      <st-skeleton class="cards" [loading]="!data()" [lines]="6">
        @if (data(); as v) {
          <section class="card stack" aria-labelledby="dm-title">
            <h2 id="dm-title">{{ t('admin.dom.title') }}</h2>
            <p>{{ t(v.mode === 'dokploy' ? (v.needsRedeploy ? 'admin.dom.modeCompose' : 'admin.dom.modeApp') : 'admin.dom.modeManual', { target: v.target }) }}</p>
            @if (v.mode === 'manual') { <p class="note small" role="note">{{ t('admin.dom.manualHow', { target: v.target }) }}</p> }
            @if (v.needsRedeploy) {
              <div class="row"><button st-button type="button" [loading]="busy() === 'redeploy'" [disabled]="!!busy()" (click)="confirmRedeploy.set(true)">{{ t('admin.dom.redeploy') }}</button>
                <span class="muted small">{{ t('admin.dom.redeployHint') }}</span></div>
            }
          </section>

          <section class="card stack" aria-labelledby="dm-todo">
            <h2 id="dm-todo">{{ t('admin.dom.todo') }}</h2>
            @if (!tasks().add.length && !tasks().drop.length) {
              <p class="muted small" data-test="nothing">{{ t('admin.dom.nothing') }}</p>
            }
            @for (d of tasks().add; track d.id) {
              <div class="task row between" [attr.data-test]="'add-' + d.hostname">
                <div class="stack tight">
                  <strong class="wrap">{{ d.displayName }}</strong>
                  @if (d.displayName !== d.hostname) { <code class="small wrap">{{ d.hostname }}</code> }
                  <span class="muted small">{{ t('admin.dom.toAdd', { org: d.organizationName, project: d.projectName ?? '-' }) }}</span>
                </div>
                <button st-button variant="primary" size="sm" type="button" [loading]="busy() === d.id" [disabled]="!!busy()" (click)="activate(d)">{{ t('admin.dom.activate') }}</button>
              </div>
            }
            @for (d of tasks().drop; track d.id) {
              <div class="task row between" [attr.data-test]="'drop-' + d.hostname">
                <div class="stack tight">
                  <strong class="wrap">{{ d.displayName }}</strong>
                  @if (d.displayName !== d.hostname) { <code class="small wrap">{{ d.hostname }}</code> }
                  <span class="muted small">{{ t(d.inDokploy ? 'admin.dom.dropPending' : 'admin.dom.toDrop', { org: d.organizationName }) }}</span>
                </div>
                @if (!d.inDokploy) {
                  <button st-button size="sm" type="button" [loading]="busy() === d.id" [disabled]="!!busy()" (click)="forget(d)">{{ t('admin.dom.forget') }}</button>
                }
              </div>
            }
          </section>

          <section class="card stack" aria-labelledby="dm-all">
            <h2 id="dm-all">{{ t('admin.dom.all', { n: v.domains.length }) }}</h2>
            @if (!v.domains.length) {
              <p class="muted small">{{ t('admin.dom.none') }}</p>
            } @else {
              <div class="scroll" tabindex="0" [attr.aria-label]="t('admin.dom.all', { n: v.domains.length })">
                <table>
                  <thead><tr>
                    <th scope="col">{{ t('admin.dom.col.host') }}</th><th scope="col">{{ t('admin.dom.col.org') }}</th>
                    <th scope="col">{{ t('admin.dom.col.status') }}</th><th scope="col">{{ t('admin.dom.col.since') }}</th>
                  </tr></thead>
                  <tbody>
                    @for (d of v.domains; track d.id) {
                      <tr>
                        <td class="wrap">{{ d.displayName }}@if (d.displayName !== d.hostname) { <br /><code class="muted small">{{ d.hostname }}</code> }</td>
                        <td><a [routerLink]="['/admin/organizations', d.organizationId]">{{ d.organizationName }}</a><br /><span class="muted small">{{ d.projectName ?? '-' }}</span></td>
                        <td>
                          <st-badge [tone]="d.status === 'active' ? 'success' : d.status === 'error' ? 'danger' : 'neutral'">{{ t('domain.status.' + d.status) }}</st-badge>
                          @if (d.lastError) { <br /><span class="small" [class.err]="d.status === 'error'">{{ reason(d, v) }}</span> }
                          @if (d.status === 'error' && d.verifiedAt) {
                            <br /><button st-button size="sm" variant="ghost" type="button" [disabled]="!!busy()" (click)="releasing.set(d)">{{ t('admin.dom.release') }}</button>
                          }
                          @if (d.moduleLostAt && d.status !== 'removed') { <br /><span class="small warn">{{ t('admin.dom.moduleLost', { date: i18n.date(d.moduleLostAt) }) }}</span> }
                        </td>
                        <td class="nw small">{{ i18n.date(d.activatedAt ?? d.verifiedAt ?? d.createdAt) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        }
      </st-skeleton>
    }
    <st-confirm-sheet [open]="!!releasing()" (openChange)="$event || releasing.set(null)" [title]="t('admin.dom.release')"
      [message]="t('admin.dom.releaseConfirm', { host: releasing()?.displayName ?? '', org: releasing()?.organizationName ?? '' })" [confirmLabel]="t('admin.dom.release')" [danger]="true" (confirmed)="release()" />
    <st-confirm-sheet [(open)]="confirmRedeploy" [title]="t('admin.dom.redeploy')" [message]="t('admin.dom.redeployConfirm')" [confirmLabel]="t('admin.dom.redeploy')" (confirmed)="redeploy()" />
  `,
  styles: `
    :host { display: block; } /* no gap: the closed confirmation sheets are children too */
    p { margin: 0; max-width: 72ch; } .note { padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .stack.tight { gap: var(--sp-1); }
    .task { padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-control); }
    .scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-14, var(--fs-15)); }
    th { text-align: left; font-weight: 600; color: var(--text-2); font-size: var(--fs-13); padding: var(--sp-2); }
    td { padding: var(--sp-2); border-top: 1px solid var(--border); vertical-align: top; }
    .wrap { overflow-wrap: anywhere; } .nw { white-space: nowrap; } .err { color: var(--danger-text); } .warn { color: var(--warning); }
  `,
})
export class AdminDomainsPage implements OnInit {
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly data = signal<AdminCustomDomains | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly confirmRedeploy = signal(false);
  protected readonly releasing = signal<AdminCustomDomain | null>(null);
  protected readonly tasks = computed(() => { const v = this.data(); return v ? todo(v) : { add: [], drop: [] }; });

  ngOnInit(): void { this.load().catch((e: unknown) => this.error.set(errorText(this.t, e))); }

  protected async load(): Promise<void> {
    this.error.set('');
    try {
      this.data.set(await firstValueFrom(this.api.customDomains()));
    } catch (e) {
      this.error.set(errorText(this.t, e));
    }
  }

  protected reason(d: AdminCustomDomain, v: AdminCustomDomains): string {
    const key = d.lastError && REASONS.has(d.lastError) ? 'domain.reason.' + d.lastError : 'domain.reason.other';
    return this.t(key, { host: d.displayName, target: v.target, detail: d.lastErrorDetail ?? '', txt: `_sheeptrack-domain.${d.hostname}` });
  }

  private async act(id: string, call: () => Promise<unknown>, okKey: string, params: Record<string, string>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(id);
    try {
      await call();
      this.toasts.show(this.t(okKey, params), 'success');
      await this.load();
    } catch (e) {
      const reason = (e as { error?: { reason?: string } })?.error?.reason;
      this.toasts.show(reason && OPERATOR_ERRORS.has(reason) ? this.t('admin.dom.err.' + reason) : errorText(this.t, e), 'error');
    } finally {
      this.busy.set(null);
    }
  }

  protected activate(d: AdminCustomDomain) { return this.act(d.id, () => firstValueFrom(this.api.activateCustomDomain(d.id)), 'admin.dom.activated', { host: d.displayName }); }
  protected forget(d: AdminCustomDomain) { return this.act(d.id, () => firstValueFrom(this.api.forgetCustomDomain(d.id)), 'admin.dom.forgotten', { host: d.displayName }); }
  protected release() {
    const d = this.releasing();
    this.releasing.set(null);
    if (d) void this.act(d.id, () => firstValueFrom(this.api.forgetCustomDomain(d.id)), 'admin.dom.released', { host: d.displayName });
  }
  protected redeploy() { return this.act('redeploy', () => firstValueFrom(this.api.redeployForDomains()), 'admin.dom.redeployed', {}); }
}
