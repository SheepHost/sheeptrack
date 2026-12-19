import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Input, Skeleton, Toasts } from '../../ui';
import { Entitlements } from '../organization/entitlements';
import { PremiumGate } from '../organization/premium-gate';
import { CustomDomain, CustomDomainStatus, CustomDomainView, SettingsApi } from './settings.api';

/** The server checks again on its own; the page reloads the list this often while a domain is still on its way. */
const POLL_MS = 20_000;
const WAITING = new Set<CustomDomainStatus>(['pending_dns', 'waiting_operator', 'cert_pending']);
const REASONS = new Set(['cname_missing', 'cname_elsewhere', 'a_elsewhere', 'txt_missing', 'txt_mismatch', 'dns_timeout', 'module_required', 'hostname_taken', 'dokploy_unreachable', 'dokploy_rejected', 'https_failed']);
const ADD_ERRORS = new Set(['hostname_empty', 'hostname_invalid', 'hostname_wildcard', 'hostname_ip', 'hostname_too_long', 'hostname_apex', 'hostname_internal', 'hostname_own', 'too_many']);

/** Message key of a refused add (reason codes of the server). */
export function addErrorKey(e: unknown): string {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 402) return 'domain.err.locked';
    if (e.status === 409) return 'domain.err.duplicate';
    if (e.status === 403) return 'domain.err.denied';
    if (e.status === 400 && ADD_ERRORS.has(e.error?.reason)) return 'domain.err.' + e.error.reason;
    if (e.status === 0) return 'domain.err.offline';
  }
  return 'domain.err.generic';
}

/** Message key of the last failed check; unknown codes get a generic line (never blank). */
export const reasonKey = (r: string | null): string => (r && REASONS.has(r) ? 'domain.reason.' + r : 'domain.reason.other');

export function statusTone(s: CustomDomainStatus): 'success' | 'danger' | 'neutral' {
  if (s === 'active') return 'success';
  return s === 'error' ? 'danger' : 'neutral';
}

/** Message key of a failed "Check now" (HTTP status, 0 when offline). */
export function checkErrorKey(status: number): string {
  switch (status) {
    case 429: return 'domain.err.tooSoon';
    case 402: return 'domain.err.locked';
    case 0: return 'domain.err.offline';
    default: return 'domain.err.checkFailed';
  }
}

/** Message key of a failed removal (HTTP status, 0 when offline). */
export function removeErrorKey(status: number): string {
  if (status === 409) return 'domain.err.busy';
  return status === 0 ? 'domain.err.offline' : 'domain.err.removeFailed';
}

const httpStatus = (err: unknown): number => (err instanceof HttpErrorResponse ? err.status : 0);

/**
 * Settings > Installation > Custom domain (paid module `custom_domain`): the SDK sends to a subdomain of the customer's own site.
 * Admins add a host name, copy the two DNS records, and follow the state; members and viewers read it. Without the module the premium card
 * shows, unless domains exist (then the grace period banner and removal stay available).
 */
@Component({
  selector: 'st-settings-custom-domain',
  imports: [Badge, Button, ConfirmSheet, Input, PremiumGate, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <section class="card stack" aria-labelledby="cd-title">
        <h2 id="cd-title">{{ t('domain.title') }}</h2>
        <p class="err small" role="alert">{{ t('domain.loadFailed') }}</p>
        <div class="row"><button st-button type="button" (click)="reload()">{{ t('domain.retry') }}</button></div>
      </section>
    } @else if (!view()) {
      <section class="card stack" aria-busy="true"><st-skeleton [loading]="true" [lines]="3"><span></span></st-skeleton></section>
    } @else if (view(); as v) {
      @if (!v.moduleActive && !v.domains.length) {
        <st-premium-gate module="custom_domain">
          <!-- Shown only when the organization's module list has not caught up with the server's answer yet. -->
          <section class="card stack"><h2>{{ t('premium.module.custom_domain') }}</h2><p class="muted">{{ t('premium.module.custom_domain.hint') }}</p></section>
        </st-premium-gate>
      } @else {
        <section class="card stack" aria-labelledby="cd-title" data-test="custom-domain">
          <div class="row between">
            <h2 id="cd-title">{{ t('domain.title') }}</h2>
            <st-badge tone="primary">{{ t('premium.badge') }}</st-badge>
          </div>
          <p class="muted small">{{ t('domain.hint') }}</p>
          @if (v.tenancy === 'single') { <p class="note small" role="note">{{ t('domain.selfHosted') }}</p> }
          @if (v.graceEndsAt) {
            <p class="banner small" role="alert" data-test="grace">
              {{ t('domain.grace', { date: i18n.date(v.graceEndsAt) }) }}
              @if (ent.hosted()) { <a [routerLink]="['/organization']" [queryParams]="{ tab: 'plan' }">{{ t('premium.cta') }}</a> }
            </p>
          }

          @if (!v.domains.length) {
            <p class="muted small" data-test="empty">{{ t('domain.empty') }}</p>
          }
          <ul class="domains" role="list">
            @for (d of v.domains; track d.id) {
              <li class="stack" [attr.data-test]="'domain-' + d.hostname">
                <div class="row between">
                  <div class="row tight">
                    <strong class="host">{{ d.displayName }}</strong>
                    @if (d.displayName !== d.hostname) { <code class="muted small">{{ d.hostname }}</code> }
                    <st-badge [tone]="tone(d.status)">{{ t('domain.status.' + d.status) }}</st-badge>
                  </div>
                  @if (admin()) {
                    <div class="row tight">
                      @if (d.status !== 'active' && v.moduleActive) {
                        <button st-button size="sm" type="button" [loading]="busy() === 'check:' + d.id" [disabled]="!!busy()" (click)="check(d)">{{ t('domain.check') }}</button>
                      }
                      <button st-button size="sm" variant="ghost" type="button" [disabled]="!!busy()" (click)="removing.set(d)">{{ t('domain.remove') }}</button>
                    </div>
                  }
                </div>
                <p class="small" [class.err]="d.status === 'error'" [class.muted]="d.status !== 'error'" role="status">{{ explain(d, v) }}</p>
                @if (d.status !== 'active' && d.lastError && d.status !== 'error') { <p class="small warn">{{ reason(d, v) }}</p> }
                @if (d.status === 'active') {
                  <p class="small">{{ t('domain.activeHint', { url: d.url }) }}</p>
                }
                @if (d.status === 'pending_dns' || (d.status === 'error' && !d.verifiedAt)) {
                  <div class="records">
                    <p class="small">{{ t('domain.recordsHint') }}</p>
                    <table>
                      <caption class="sr-only">{{ t('domain.records', { host: d.displayName }) }}</caption>
                      <thead><tr><th scope="col">{{ t('domain.col.type') }}</th><th scope="col">{{ t('domain.col.name') }}</th><th scope="col">{{ t('domain.col.value') }}</th><th scope="col"><span class="sr-only">{{ t('domain.copy') }}</span></th></tr></thead>
                      <tbody>
                        @for (r of d.records; track r.type) {
                          <tr>
                            <td><code>{{ r.type }}</code></td>
                            <td class="wrap"><code>{{ r.name }}</code></td>
                            <td class="wrap"><code>{{ r.value }}</code></td>
                            <td><button st-button size="sm" variant="ghost" type="button" [attr.aria-label]="t('domain.copyValue', { type: r.type })" (click)="toasts.copy(r.value, 'projects.copied')">{{ t('domain.copy') }}</button></td>
                          </tr>
                        }
                      </tbody>
                    </table>
                    <p class="muted small">{{ t('domain.proxyHint') }}</p>
                  </div>
                }
                @if (d.lastCheckedAt) { <p class="muted small">{{ t('domain.lastChecked', { when: i18n.recent(d.lastCheckedAt) }) }}</p> }
              </li>
            }
          </ul>

          @if (admin() && v.moduleActive && v.domains.length < v.max) {
            <form class="row add" (submit)="add($event)" novalidate>
              <st-input class="grow" [label]="t('domain.add')" inputmode="url" autocomplete="off" placeholder="stats.example.com" [(value)]="hostname" [error]="addError()" />
              <button st-button variant="primary" type="submit" [loading]="busy() === 'add'" [disabled]="!!busy() || !hostname().trim()">{{ t('domain.addBtn') }}</button>
            </form>
            <p class="muted small">{{ t('domain.addHint') }}</p>
          } @else if (admin() && v.moduleActive) {
            <p class="muted small">{{ t('domain.max', { n: v.max }) }}</p>
          } @else if (!admin() && !v.domains.length) {
            <p class="muted small">{{ t('domain.askAdmin') }}</p>
          }
        </section>
      }
    }
    <st-confirm-sheet [open]="!!removing()" (openChange)="!$event && removing.set(null)" [title]="t('domain.remove')"
      [message]="t('domain.removeConfirm', { host: removing()?.displayName ?? '' })" [confirmLabel]="t('domain.remove')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .row.tight { gap: var(--sp-2); } .between { justify-content: space-between; }
    .card { min-width: 0; grid-template-columns: minmax(0, 1fr); }
    p { margin: 0; } .host { overflow-wrap: anywhere; } .wrap { overflow-wrap: anywhere; word-break: break-all; }
    .domains { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .domains > li { padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-control); min-width: 0; }
    .records { display: grid; gap: var(--sp-2); min-width: 0; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-13); table-layout: fixed; }
    th { text-align: left; font-weight: 600; color: var(--text-2); padding: var(--sp-1) var(--sp-2); }
    th:first-child { width: 4.5rem; } th:last-child { width: 5.5rem; }
    td { padding: var(--sp-2); vertical-align: top; border-top: 1px solid var(--border); }
    td code { font-size: var(--fs-13); }
    .add { align-items: end; } .add .grow { flex: 1 1 16rem; }
    .note { padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .banner { padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); color: var(--warning); font-weight: 560; }
    .banner a { margin-left: var(--sp-2); }
    .warn { color: var(--warning); } .err { color: var(--danger-text); }
    @media (max-width: 560px) { th:first-child { width: 3.5rem; } th:last-child { width: 4.5rem; } }
  `,
})
export class SettingsCustomDomain {
  readonly projectId = input.required<string>();
  /** Admins add, check and remove; everyone else reads. */
  readonly admin = input(false);
  /** A domain became active or went away: the install snippet above changes host. */
  readonly changed = output<void>();
  private readonly api = inject(SettingsApi);
  protected readonly toasts = inject(Toasts);
  protected readonly ent = inject(Entitlements);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly view = signal<CustomDomainView | null>(null);
  protected readonly failed = signal(false);
  protected readonly hostname = signal('');
  protected readonly addError = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly removing = signal<CustomDomain | null>(null);
  protected readonly tone = statusTone;
  private readonly waiting = computed(() => this.view()?.domains.some((d) => WAITING.has(d.status) || (d.status === 'error' && !d.verifiedAt)) ?? false);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private run = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.run++; clearTimeout(this.timer); });
    effect(() => {
      const id = this.projectId();
      untracked(() => { this.view.set(null); this.hostname.set(''); this.addError.set(''); this.removing.set(null); void this.load(id, ++this.run); });
    });
    effect(() => { this.hostname(); untracked(() => this.addError.set('')); });
  }

  protected reload(): void { void this.load(this.projectId(), ++this.run); }

  private async load(id: string, run: number): Promise<void> {
    clearTimeout(this.timer);
    try {
      const before = this.activeHosts();
      const v = await firstValueFrom(this.api.customDomains(id));
      if (run !== this.run) return;
      this.failed.set(false);
      this.view.set(v);
      if (before !== null && before !== this.activeHosts()) this.changed.emit();
    } catch {
      if (run !== this.run) return;
      if (!this.view()) this.failed.set(true);
    }
    if (run === this.run && this.waiting()) this.timer = setTimeout(() => { if (!document.hidden) void this.load(id, run); else this.reschedule(id, run); }, POLL_MS);
  }

  private reschedule(id: string, run: number): void {
    this.timer = setTimeout(() => (document.hidden ? this.reschedule(id, run) : void this.load(id, run)), POLL_MS);
  }

  private activeHosts(): string | null {
    const v = this.view();
    return v ? v.domains.filter((d) => d.status === 'active').map((d) => d.hostname).join(',') : null;
  }

  protected explain(d: CustomDomain, v: CustomDomainView): string {
    if (d.status === 'error') return this.reason(d, v);
    if (d.status === 'cert_pending' && v.needsRedeploy) return this.t('domain.explain.cert_pending_redeploy');
    return this.t('domain.explain.' + d.status);
  }

  protected reason(d: CustomDomain, v: CustomDomainView): string {
    const txt = d.records.find((r) => r.type === 'TXT')?.name ?? '';
    return this.t(reasonKey(d.lastError), { host: d.displayName, target: v.target, detail: d.lastErrorDetail ?? '', txt });
  }

  protected async add(e: Event): Promise<void> {
    e.preventDefault();
    const host = this.hostname().trim();
    if (!host || this.busy()) return;
    this.busy.set('add');
    const run = this.run;
    try {
      const d = await firstValueFrom(this.api.addCustomDomain(this.projectId(), host));
      if (run !== this.run) return;
      this.hostname.set('');
      this.toasts.show(this.t('domain.added', { host: d.displayName }), 'success');
      await this.load(this.projectId(), run);
    } catch (err) {
      if (run !== this.run) return;
      const key = addErrorKey(err);
      if (key === 'domain.err.locked') void this.ent.refresh();
      this.addError.set(this.t(key, { n: this.view()?.max ?? 5 }));
    } finally {
      if (run === this.run) this.busy.set(null);
    }
  }

  protected async check(d: CustomDomain): Promise<void> {
    if (this.busy()) return;
    this.busy.set('check:' + d.id);
    const run = this.run;
    try {
      const fresh = await firstValueFrom(this.api.checkCustomDomain(this.projectId(), d.id));
      if (run !== this.run) return;
      this.toasts.show(this.t(fresh.status === 'active' ? 'domain.checkedActive' : 'domain.checked', { host: fresh.displayName }), fresh.status === 'error' ? 'error' : 'success');
      await this.load(this.projectId(), run);
    } catch (err) {
      if (run !== this.run) return;
      this.toasts.show(this.t(checkErrorKey(httpStatus(err))), 'error');
    } finally {
      if (run === this.run) this.busy.set(null);
    }
  }

  protected async remove(): Promise<void> {
    const d = this.removing();
    if (!d || this.busy()) return;
    this.removing.set(null);
    this.busy.set('remove:' + d.id);
    const run = this.run;
    try {
      await firstValueFrom(this.api.removeCustomDomain(this.projectId(), d.id));
      if (run !== this.run) return;
      this.toasts.show(this.t('domain.removed', { host: d.displayName }), 'success');
      await this.load(this.projectId(), run);
    } catch (err) {
      if (run !== this.run) return;
      this.toasts.show(this.t(removeErrorKey(httpStatus(err))), 'error');
    } finally {
      if (run === this.run) this.busy.set(null);
    }
  }
}
