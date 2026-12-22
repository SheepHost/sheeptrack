import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Button, ConfirmSheet, Toasts } from '../../ui';
import { Select } from '../../ui/select';
import { LegalApi, SupportGrant } from '../legal/legal.api';
import { activeGrants } from '../legal/legal.logic';

const HOURS = [1, 4, 24, 72, 168];

/** Organization > Contracts and privacy: an owner lets the support team in for a limited time, sees until when, and ends it (FR-ORG-13). */
@Component({
  selector: 'st-organization-support',
  imports: [Button, ConfirmSheet, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="support-title">
      <h2 id="support-title">{{ t('support.access') }}</h2>
      <p class="muted small">{{ t('support.access.hint') }}</p>
      @if (failed()) {
        <div class="row"><p class="err grow" role="alert">{{ t('support.access.loadFailed') }}</p><button st-button size="sm" type="button" (click)="load()">{{ t('offline.retry') }}</button></div>
      } @else if (grants()) {
        @if (active().length) {
          <ul role="status">
            @for (g of active(); track g.id) {
              <li class="row"><span class="grow">{{ t('support.access.until', { date: i18n.date(g.expiresAt) }) }}</span>
                @if (owner()) { <button st-button type="button" [loading]="busy()" (click)="withdraw(g)">{{ t('support.access.withdraw') }}</button> }</li>
            }
          </ul>
        } @else {
          <p role="status">{{ t('support.access.none') }}</p>
          @if (owner()) {
            <div class="form-row">
              <st-select [label]="t('support.access.for')" [options]="options()" [(value)]="hours" />
              <button st-button type="button" [loading]="busy()" (click)="asking.set(true)">{{ t('support.access.grant') }}</button>
            </div>
          }
        }
        @if (!owner()) { <p class="muted small">{{ t('support.access.ownerOnly') }}</p> }
      }
    </section>
    <st-confirm-sheet [(open)]="asking" [title]="t('support.access.grant')" [message]="t('support.access.confirm', { duration: label(+hours()) })" [confirmLabel]="t('support.access.grant')" (confirmed)="grant()" />
  `,
  styles: `p { max-width: 72ch; } .err { color: var(--danger-text); } ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); } .grow { flex: 1 1 14rem; min-width: 0; }`,
})
export class OrganizationSupport {
  readonly orgId = input.required<string>();
  readonly owner = input(false);
  private readonly api = inject(LegalApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly grants = signal<SupportGrant[] | null>(null);
  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly asking = signal(false);
  protected readonly hours = signal('24');
  /** Moves on so that an access that ends disappears from an open page. */
  private readonly now = signal(Date.now());
  protected readonly active = computed(() => activeGrants(this.grants() ?? [], this.now()));
  protected readonly options = computed(() => HOURS.map((h) => ({ value: String(h), label: this.label(h) })));

  constructor() {
    effect(() => { this.orgId(); untracked(() => { this.grants.set(null); this.asking.set(false); void this.load(); }); });
    const timer = setInterval(() => this.now.set(Date.now()), 30_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected label(h: number): string { return h < 48 ? this.t(h === 1 ? 'support.access.hour' : 'support.access.hours', { n: h }) : this.t('support.access.days', { n: h / 24 }); }

  protected async load(): Promise<void> {
    const id = this.orgId();
    this.failed.set(false);
    try { const l = await firstValueFrom(this.api.supportGrants(id)); if (id === this.orgId()) { this.now.set(Date.now()); this.grants.set(l); } }
    catch { if (id === this.orgId()) this.failed.set(true); }
  }

  protected async grant(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.grantSupport(id, Number(this.hours()))); this.toasts.show(this.t('support.access.granted'), 'success'); }
    catch { this.toasts.show(this.t('support.access.failed'), 'error'); } finally { this.busy.set(false); }
    if (id === this.orgId()) await this.load();
  }

  /** Withdrawing is the safe direction: no confirmation. Already withdrawn elsewhere (404) is the wanted result. */
  protected async withdraw(g: SupportGrant): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set(true);
    try { await firstValueFrom(this.api.withdrawSupport(id, g.id)); this.toasts.show(this.t('support.access.withdrawn'), 'success'); }
    catch (err) { if (!(err instanceof HttpErrorResponse && err.status === 404)) this.toasts.show(this.t('support.access.withdrawFailed'), 'error'); } finally { this.busy.set(false); }
    if (id === this.orgId()) await this.load();
  }
}
