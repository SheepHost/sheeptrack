import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Toasts } from '../../ui';
import { LoadError } from '../observe/load-error';
import { Billing, BillingPlan, OrganizationApi } from './organization.api';

/** Statuses during which the paid plan applies (mirrors the server). */
export const PAID_STATUSES = ['active', 'trialing', 'past_due'];
export const billingTone = (status: string) => (status === 'active' || status === 'trialing' ? 'success' : status === 'past_due' || status === 'unpaid' ? 'danger' : 'neutral');

/** FR-ORG-14: subscription status, self-serve plans (Stripe Checkout) and the billing portal. Hidden when billing is off. */
@Component({
  selector: 'st-organization-billing',
  imports: [Badge, Button, LoadError],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (data(); as b) {
      @if (b.enabled) {
        <section class="card stack" aria-labelledby="billing-title">
          <div class="row">
            <h2 id="billing-title">{{ t('org.billing') }}</h2>
            <st-badge [tone]="tone(b.status)">{{ t('org.billing.status.' + b.status) }}</st-badge>
          </div>
          @if (b.status === 'past_due') { <p class="err small" role="alert">{{ t('org.billing.pastDue') }}</p> }
          @if (b.currentPeriodEnd && paid()) {
            <p class="muted small">{{ t(b.cancelAtPeriodEnd ? 'org.billing.endsOn' : 'org.billing.renewsOn', { date: i18n.date(b.currentPeriodEnd) }) }}</p>
          }
          @if (!owner()) { <p class="muted small">{{ t('org.billing.ownerOnly') }}</p> }
          @if (owner() && b.hasCustomer) {
            <div><button st-button type="button" [loading]="busy() === 'portal'" (click)="portal()">{{ t('org.billing.manage') }}</button></div>
          }
          @if (!paid() && b.plans.length) {
            <ul class="plans" role="list">
              @for (p of b.plans; track p.id) {
                <li class="plan card">
                  <strong>{{ p.name }}</strong>
                  <span class="num price">{{ price(p) }}</span>
                  <span class="muted small">{{ summary(p) }}</span>
                  @if (owner()) {
                    <button st-button variant="primary" type="button" [disabled]="b.plan?.id === p.id" [loading]="busy() === p.id" (click)="subscribe(p)">
                      {{ b.plan?.id === p.id ? t('org.billing.current') : t('org.billing.choose') }}
                    </button>
                  }
                </li>
              }
            </ul>
          }
        </section>
      }
    } @else if (failed()) { <st-load-error (retry)="load(orgId())" /> }
  `,
  styles: `
    .plans { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr)); }
    .plan { display: grid; gap: var(--sp-2); align-content: start; }
    .price { font-size: 1.5rem; font-weight: 600; }
  `,
})
export class OrganizationBilling {
  readonly orgId = input.required<string>();
  readonly owner = input(false);
  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly data = signal<Billing | null>(null);
  protected readonly failed = signal(false);
  protected readonly busy = signal<string | null>(null);
  protected readonly paid = computed(() => PAID_STATUSES.includes(this.data()?.status ?? ''));
  protected readonly tone = billingTone;

  constructor() {
    effect(() => {
      const id = this.orgId();
      untracked(() => void this.load(id));
    });
    // Back from Stripe Checkout: confirm, then drop the query parameter.
    const back = this.route.snapshot.queryParamMap.get('billing');
    if (back === 'success' || back === 'cancel') {
      this.toasts.show(this.t(back === 'success' ? 'org.billing.success' : 'org.billing.cancelled'), back === 'success' ? 'success' : 'info');
      void this.router.navigate([], { queryParams: { billing: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  protected async load(id: string) {
    this.failed.set(false);
    try { const b = await firstValueFrom(this.api.billing(id)); if (id === this.orgId()) this.data.set(b); }
    catch { if (id === this.orgId()) { this.data.set(null); this.failed.set(true); } }
  }

  /** shortcut: prices shown in EUR (display only, Stripe charges its own price currency); add a currency column for multi-currency. */
  protected price(p: BillingPlan) {
    return p.monthlyPriceCents == null ? '' : this.t('org.billing.perMonth', { price: new Intl.NumberFormat(this.i18n.lang(), { style: 'currency', currency: 'EUR', maximumFractionDigits: p.monthlyPriceCents % 100 ? 2 : 0 }).format(p.monthlyPriceCents / 100) });
  }

  protected summary(p: BillingPlan) {
    const l = p.limits ?? {};
    const parts = [
      l.events_per_month != null && this.t('org.billing.events', { n: this.i18n.number(l.events_per_month) }),
      l.replay_sessions_per_month != null && this.t('org.billing.replays', { n: this.i18n.number(l.replay_sessions_per_month) }),
      l.projects != null && this.t('org.billing.projects', { n: this.i18n.number(l.projects) }),
    ];
    return parts.filter(Boolean).join(' · ');
  }

  protected async subscribe(p: BillingPlan) { await this.go(p.id, () => this.api.checkout(this.orgId(), p.id)); }
  protected async portal() { await this.go('portal', () => this.api.billingPortal(this.orgId())); }

  private async go(key: string, call: () => ReturnType<OrganizationApi['checkout']>) {
    this.busy.set(key);
    try { window.location.assign((await firstValueFrom(call())).url); }
    catch { this.toasts.show(this.t('org.billing.failed'), 'error'); this.busy.set(null); }
  }
}
