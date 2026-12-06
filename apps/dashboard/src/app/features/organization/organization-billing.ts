import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Skeleton, Toasts, Toggle } from '../../ui';
import { Select } from '../../ui/select';
import { LoadError } from '../observe/load-error';
import { GB, MAX_PAID_PROJECTS, UsageRow, clampProjects, formatMoney, quote, sameSelection, usageRows } from './billing.logic';
import { Entitlements } from './entitlements';
import { Billing, BillingCatalog, BillingSelection, OrganizationApi } from './organization.api';

/** Statuses during which the paid plan applies (mirrors the server). */
export const PAID_STATUSES = ['active', 'trialing', 'past_due'];
export const billingTone = (status: string) => (status === 'active' || status === 'trialing' ? 'success' : status === 'past_due' || status === 'unpaid' ? 'danger' : 'neutral');

/**
 * Organization > Plan: this month's usage against the limits, then the subscription builder (paid projects, premium modules, currency)
 * with a live monthly total, and the Stripe Checkout / portal buttons. Prices come from the server catalog; no currency is hard-coded.
 */
@Component({
  selector: 'st-organization-billing',
  imports: [Badge, Button, LoadError, Select, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <st-load-error [message]="t('org.billing.loadFailed')" (retry)="reload()" />
    } @else if (!ready()) {
      <st-skeleton [loading]="true" [lines]="5" />
    } @else if (!on()) {
      <p class="muted small" data-test="billing-off">{{ t('org.billing.off') }}</p>
    } @else {
      @let b = data()!;
      @let c = catalog()!;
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

        <h3>{{ t('org.billing.usage') }}</h3>
        <ul class="usage" role="list">
          @for (r of usage(); track r.key) {
            <li>
              <div class="row between">
                <span>{{ t('org.billing.usage.' + r.key) }}</span>
                <span class="num small muted">{{ used(r) }} / {{ r.limit == null ? t('org.usage.noLimit') : used(r, r.limit) }}</span>
              </div>
              @if (r.pct != null) {
                <div class="bar" role="progressbar" [attr.aria-label]="t('org.billing.usage.' + r.key)" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="round(r.pct)" [attr.data-tone]="r.tone">
                  <span [style.width.%]="r.pct"></span>
                </div>
              }
            </li>
          }
        </ul>

        <h3>{{ t('org.billing.build') }}</h3>
        <p class="muted small">{{ t('org.billing.freeProject', { n: c.free.projects }) }}</p>

        <st-select [label]="t('org.billing.currency')" [options]="currencyOptions()" [value]="currency()" (valueChange)="setCurrency($event)" />
        @if (paid()) { <p class="muted small">{{ t('org.billing.currencyLocked') }}</p> }

        <div class="line">
          <div>
            <strong id="paid-label">{{ t('org.billing.paidProjects') }}</strong>
            <p class="muted small">{{ unitLabel() }}</p>
          </div>
          <div class="stepper">
            <button st-button size="sm" type="button" variant="secondary" [attr.aria-label]="t('org.billing.fewer')" [disabled]="!owner() || paidProjects() <= 0" (click)="setProjects(paidProjects() - 1)">−</button>
            <input type="number" inputmode="numeric" min="0" [max]="max" step="1" class="num" aria-labelledby="paid-label" [value]="paidProjects()" [disabled]="!owner()" (change)="setProjects($any($event.target).value, $event)" />
            <button st-button size="sm" type="button" variant="secondary" [attr.aria-label]="t('org.billing.more')" [disabled]="!owner() || paidProjects() >= max" (click)="setProjects(paidProjects() + 1)">+</button>
          </div>
        </div>

        <h3>{{ t('org.billing.modules') }}</h3>
        <ul class="modules" role="list">
          @for (m of c.modules; track m.key) {
            <li class="line">
              <div>
                <strong>{{ m.name }}</strong>
                <p class="muted small">{{ m.description }}</p>
                <p class="small num" [class.err]="!hasPrice(m.key)">{{ modulePrice(m.key) }}</p>
              </div>
              <st-toggle [label]="m.name" [checked]="modules().includes(m.key)" [disabled]="!owner() || (!hasPrice(m.key) && !modules().includes(m.key))" (checkedChange)="setModule(m.key, $event)" />
            </li>
          }
        </ul>

        <div class="total" aria-live="polite">
          <span>{{ t('org.billing.total') }}</span>
          <strong class="num amount" data-test="total">{{ totalLabel() }}</strong>
        </div>
        @if (q().missing.length) { <p class="err small" role="alert">{{ t('org.billing.noPrice', { currency: currency() }) }}</p> }

        @if (owner()) {
          <div class="row">
            <button st-button variant="primary" type="button" [loading]="busy() === 'save'" [disabled]="!!busy() || !canSubmit()" (click)="submit()">
              {{ t(paid() ? 'org.billing.update' : 'org.billing.subscribe') }}
            </button>
            @if (b.hasCustomer) {
              <button st-button type="button" [loading]="busy() === 'portal'" [disabled]="!!busy()" (click)="portal()">{{ t('org.billing.manage') }}</button>
            }
          </div>
          @if (hint(); as h) { <p class="muted small">{{ h }}</p> }
        }
      </section>
    }
  `,
  styles: `
    h3 { font-size: var(--fs-15); margin-top: var(--sp-2); }
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .usage, .modules { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .bar { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; margin-top: var(--sp-1); }
    .bar span { display: block; height: 100%; background: var(--primary); transition: width var(--dur-standard) var(--ease); }
    .bar[data-tone='warn'] span { background: var(--warning, #b7791f); } .bar[data-tone='danger'] span { background: var(--danger); }
    .line { display: flex; gap: var(--sp-4); align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .stepper { display: flex; gap: var(--sp-2); align-items: center; }
    .stepper input { width: 5rem; min-height: var(--hit); text-align: center; border: 1px solid var(--border-strong); border-radius: var(--r-control); background: var(--surface); color: var(--text); font: inherit; }
    .total { display: flex; justify-content: space-between; align-items: baseline; gap: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--border); }
    .amount { font-size: 1.5rem; font-weight: 600; }
  `,
})
export class OrganizationBilling {
  readonly orgId = input.required<string>();
  readonly owner = input(false);
  private readonly api = inject(OrganizationApi);
  private readonly ent = inject(Entitlements);
  private readonly toasts = inject(Toasts);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly data = signal<Billing | null>(null);
  protected readonly catalog = signal<BillingCatalog | null>(null);
  protected readonly failed = signal(false);
  protected readonly busy = signal<'save' | 'portal' | null>(null);
  protected readonly currency = signal('');
  protected readonly paidProjects = signal(0);
  protected readonly modules = signal<string[]>([]);
  protected readonly max = MAX_PAID_PROJECTS;
  protected readonly tone = billingTone;
  /** The owner has edited the form: a reload (return from Stripe) must not wipe it. */
  private touched = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected readonly ready = computed(() => !!this.data() && !!this.catalog());
  protected readonly on = computed(() => !!this.data()?.enabled && !!this.catalog()?.enabled);
  protected readonly paid = computed(() => PAID_STATUSES.includes(this.data()?.status ?? ''));
  protected readonly usage = computed<UsageRow[]>(() => usageRows(this.data()?.usage, this.data()?.limits));
  protected readonly selection = computed<BillingSelection>(() => ({ currency: this.currency(), paidProjects: this.paidProjects(), modules: this.modules() }));
  protected readonly q = computed(() => { const c = this.catalog(); return c ? quote(c, this.selection()) : { total: 0, projectsAmount: 0, missing: [] as string[] }; });
  protected readonly currencyOptions = computed(() => {
    const list = new Set([...(this.catalog()?.currencies ?? []), ...(this.currency() ? [this.currency()] : [])]);
    return [...list].map((value) => ({ value, label: value.toUpperCase() }));
  });
  protected readonly serverSelection = computed<BillingSelection>(() => {
    const b = this.data();
    return { currency: b?.currency || this.catalog()?.defaultCurrency || '', paidProjects: b?.paidProjects ?? 0, modules: b?.modules ?? [] };
  });
  protected readonly canSubmit = computed(() => {
    const s = this.selection();
    if (this.q().total == null || !s.currency || (s.paidProjects === 0 && s.modules.length === 0)) return false;
    return !this.paid() || !sameSelection(s, this.serverSelection());
  });
  protected readonly totalLabel = computed(() => {
    const total = this.q().total;
    return total == null ? '—' : this.t('org.billing.perMonth', { price: formatMoney(this.i18n.lang(), this.currency(), total) });
  });
  protected readonly hint = computed(() => {
    if (this.canSubmit() || this.q().missing.length) return '';
    const s = this.selection();
    if (s.paidProjects === 0 && s.modules.length === 0) return this.t(this.paid() ? 'org.billing.hint.cancel' : 'org.billing.hint.free');
    return this.paid() ? this.t('org.billing.hint.same') : '';
  });

  constructor() {
    effect(() => { const id = this.orgId(); untracked(() => { this.touched = false; void this.load(id); }); });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    // Back from Stripe Checkout: confirm, drop the query parameter, and look again in a few seconds (the webhook can be late).
    const back = this.route.snapshot.queryParamMap.get('billing');
    if (back === 'success' || back === 'cancel') {
      this.toasts.show(this.t(back === 'success' ? 'org.billing.success' : 'org.billing.cancelled'), back === 'success' ? 'success' : 'info');
      if (back === 'success') this.timer = setTimeout(() => { if (!this.paid()) void this.load(this.orgId()); }, 3000);
      void this.router.navigate([], { queryParams: { billing: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  protected reload() { void this.load(this.orgId()); }

  protected async load(id: string) {
    this.failed.set(false);
    try {
      const [b, c] = await Promise.all([firstValueFrom(this.api.billing(id)), firstValueFrom(this.api.billingCatalog())]);
      if (id !== this.orgId()) return;
      this.data.set(b); this.catalog.set(c);
      if (!this.touched) this.applyServer();
    } catch {
      if (id === this.orgId()) { this.data.set(null); this.catalog.set(null); this.failed.set(true); }
    }
  }

  private applyServer() {
    const s = this.serverSelection();
    this.currency.set(s.currency); this.paidProjects.set(clampProjects(s.paidProjects)); this.modules.set([...s.modules]);
  }

  protected setCurrency(v: string) { this.touched = true; this.currency.set(v); }
  protected setProjects(v: unknown, ev?: Event) {
    this.touched = true;
    const n = clampProjects(v);
    this.paidProjects.set(n);
    if (ev) (ev.target as HTMLInputElement).value = String(n); // typed junk ("abc", -3, 2.7) shows the corrected value
  }
  protected setModule(key: string, on: boolean) { this.touched = true; this.modules.update((l) => (on ? [...new Set([...l, key])] : l.filter((k) => k !== key))); }

  protected hasPrice(key: string) { return this.catalog()?.modules.find((m) => m.key === key)?.prices[this.currency()] != null; }
  protected modulePrice(key: string) {
    const p = this.catalog()?.modules.find((m) => m.key === key)?.prices[this.currency()];
    return p == null ? this.t('org.billing.noPrice', { currency: this.currency() }) : this.t('org.billing.perMonth', { price: formatMoney(this.i18n.lang(), this.currency(), p.unitAmount) });
  }
  protected unitLabel() {
    const p = this.catalog()?.project.prices[this.currency()];
    return p == null ? this.t('org.billing.noPrice', { currency: this.currency() }) : this.t('org.billing.perProject', { price: formatMoney(this.i18n.lang(), this.currency(), p.unitAmount) });
  }
  protected round(n: number) { return Math.round(n); }
  /** Events and sessions as numbers, replay storage in GB. */
  protected used(r: UsageRow, value = r.used) {
    return r.key === 'replay_bytes' ? this.t('org.billing.gb', { n: this.i18n.number(value / GB, 2) }) : this.i18n.number(value);
  }

  protected async submit() {
    if (this.busy() || !this.canSubmit()) return;
    const sel = this.selection();
    await this.run('save', async () => {
      if (this.paid()) {
        const r = await firstValueFrom(this.api.updateSubscription(this.orgId(), sel));
        if (r?.url) { this.go(r.url); return true; }
        this.toasts.show(this.t('org.billing.updated'), 'success');
        this.touched = false; await this.load(this.orgId()); void this.ent.refresh(this.orgId());
        return false;
      }
      this.go((await firstValueFrom(this.api.checkout(this.orgId(), sel))).url);
      return true;
    });
  }

  protected async portal() {
    if (this.busy()) return;
    await this.run('portal', async () => { this.go((await firstValueFrom(this.api.billingPortal(this.orgId()))).url); return true; });
  }

  /** Sends the browser to Stripe (replaced in tests). */
  protected go(url: string) { window.location.assign(url); }

  /** `call` resolves true when it sent the browser away (Stripe): the button then stays busy until the page unloads. */
  private async run(key: 'save' | 'portal', call: () => Promise<boolean | void>) {
    this.busy.set(key);
    let left = false;
    try { left = !!(await call()); }
    catch { this.toasts.show(this.t('org.billing.failed'), 'error'); }
    if (!left) this.busy.set(null);
  }
}
