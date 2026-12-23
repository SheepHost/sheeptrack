import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Skeleton, Toasts } from '../../ui';
import { Select } from '../../ui/select';
import { formatBytes } from '../admin/admin.logic';
import { LoadError } from '../observe/load-error';
import { MAX_SEATS, PLAN_ORDER, PlanAction, UsageRow, chargesNow, clampSeats, extraModules, formatMoney, planAction, planOf, planTotal, projectsRow, refusalText, seatFloor, upcomingModules, usageRows } from './billing.logic';
import { Entitlements } from './entitlements';
import { OrganizationCredits } from './organization-credits';
import { BillingCatalog, Billing, BillingOrder, CatalogPlan, Limits, OrganizationApi, PlanKey, SoldPlan } from './organization.api';

/** Stripe's webhook usually follows the return from Checkout within seconds, sometimes later: look every 3 s, ten times. */
export const WEBHOOK_WAIT_MS = 3000, WEBHOOK_TRIES = 10;

/** Statuses during which the paid plan applies (mirrors the server). */
export const PAID_STATUSES = ['active', 'trialing', 'past_due'];
export const billingTone = (status: string) => (status === 'active' || status === 'trialing' ? 'success' : status === 'past_due' || status === 'unpaid' ? 'danger' : 'neutral');

/**
 * Organization > Plan: this month's usage against the limits, then the plans on sale (Free, Starter, Premium, Enterprise) as cards with their
 * price, what they include and one button each (subscribe, upgrade, downgrade, change seats). Enterprise is per seat (a seat is a
 * member of the organization, at least 3) with a total that follows the seat selector. Starter appears once it has a price. Prices come from the server catalog; no
 * currency is hard-coded. Changes go through Stripe Checkout (first subscription) or the subscription change (then no new payment page).
 */
@Component({
  selector: 'st-organization-billing',
  imports: [Badge, Button, ConfirmSheet, LoadError, OrganizationCredits, Select, Skeleton],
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
      <section class="card stack" aria-labelledby="billing-title">
        <div class="row">
          <h2 id="billing-title">{{ t('org.billing') }}</h2>
          <st-badge [tone]="tone(b.status)">{{ t('org.billing.status.' + b.status) }}</st-badge>
        </div>
        <p data-test="current-plan">{{ t('org.billing.currentPlan', { plan: planName(current()) }) }}@if (current() === 'enterprise' && b.seats != null) { <span class="muted"> · {{ t('org.billing.seatsPaid', { n: b.seats }) }}</span> }</p>
        @if (b.status === 'past_due') { <p class="err small" role="alert">{{ t('org.billing.pastDue') }}</p> }
        @if (b.currentPeriodEnd && paid()) {
          <p class="muted small">{{ t(b.cancelAtPeriodEnd ? 'org.billing.endsOn' : 'org.billing.renewsOn', { date: i18n.date(b.currentPeriodEnd) }) }}</p>
        }
        @if (b.pendingChange; as pc) {
          <p class="small" data-test="pending">{{ t(pc.seats != null ? 'org.billing.pending.seats' : 'org.billing.pending', { plan: planName(pc.plan), n: pc.seats ?? 0, date: i18n.date(pc.effectiveAt) }) }}</p>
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
        @if (overProjects(b.projectLimit)) { <p class="small" data-test="projects-over">{{ t('org.billing.projectsOver', { n: projects(), max: b.projectLimit! }) }}</p> }

        <h3>{{ t('org.billing.plans') }}</h3>
        @if (paid()) {
          <p data-test="currency-fixed"><span class="muted">{{ t('org.billing.currency') }}</span>&ngsp;<strong>{{ currency().toUpperCase() }}</strong></p>
          <p class="muted small">{{ t('org.billing.currencyLocked') }}</p>
        } @else {
          <st-select [label]="t('org.billing.currency')" [options]="currencyOptions()" [value]="currency()" (valueChange)="currency.set($event)" />
        }

        <div class="plans-box"><div class="plans" [class.four]="plans().length > 3">
          @for (p of plans(); track p.key) {
            <article class="plan" [class.is-current]="p.key === current()" [attr.data-test]="'plan-' + p.key" [attr.aria-labelledby]="'plan-' + p.key">
              <div class="row between">
                <h4 [id]="'plan-' + p.key">{{ planName(p.key) }}</h4>
                @if (p.key === current()) { <st-badge tone="primary">{{ t('org.billing.current') }}</st-badge> }
              </div>
              <p class="price num" [attr.data-test]="'price-' + p.key">{{ priceLabel(p) }}</p>
              <ul class="feat" role="list">
                <li>{{ p.projects == null ? t('org.billing.feat.projectsUnlimited') : t(p.projects === 1 ? 'org.billing.feat.projects.one' : 'org.billing.feat.projects', { n: p.projects }) }}</li>
                <li>{{ quota(p.limits, 'events_per_month', 'org.billing.feat.events') }}</li>
                <li>{{ quota(p.limits, 'replay_sessions_per_month', 'org.billing.feat.replays') }}</li>
                <li>{{ replayStorage(p.limits) }}</li>
                @if (p.key === 'free' || p.key === 'starter') { <li>{{ t('org.billing.feat.noModule') }}</li> }
                @else {
                  @if (p.key === 'enterprise') { <li>{{ t('org.billing.feat.everythingPremium') }}</li> }
                  @for (m of moduleList(p.key); track m) { <li>{{ moduleLabel(m) }}</li> }
                  @for (m of upcomingList(p.key); track m) { <li class="muted" [attr.data-test]="'upcoming-' + m">{{ t('org.billing.feat.planned', { name: moduleLabel(m) }) }}</li> }
                }
              </ul>
              @if (p.key === 'enterprise') {
                <div class="seats">
                  <strong id="seats-label">{{ t('org.billing.seats') }}</strong>
                  <div class="stepper">
                    <button st-button size="sm" type="button" variant="secondary" [attr.aria-label]="t('org.billing.fewerSeats')" [disabled]="!owner() || seats() <= floor()" (click)="setSeats(seats() - 1)">−</button>
                    <input type="number" inputmode="numeric" [min]="floor()" [max]="maxSeats" step="1" class="num" aria-labelledby="seats-label" data-test="seats" [value]="seats()" [disabled]="!owner()" (change)="setSeats($any($event.target).value, $event)" />
                    <button st-button size="sm" type="button" variant="secondary" [attr.aria-label]="t('org.billing.moreSeats')" [disabled]="!owner() || seats() >= maxSeats" (click)="setSeats(seats() + 1)">+</button>
                  </div>
                  <p class="muted small">{{ t('org.billing.seatsHint', { min: floor(), members: b.members ?? 0, invitations: b.invitations ?? 0 }) }}</p>
                  <p class="total" aria-live="polite">{{ t('org.billing.total') }} <strong class="num" data-test="total">{{ totalLabel() }}</strong></p>
                </div>
              }
              @if (p.key !== 'free' && owner()) {
                @let act = action(p.key);
                <button st-button [variant]="act === 'current' || scheduled(p) ? 'secondary' : 'primary'" type="button" [attr.data-test]="'choose-' + p.key"
                        [loading]="busy() === p.key" [disabled]="!!busy() || act === 'current' || scheduled(p) || !orderable(p)" (click)="choose(p.key)">
                  {{ t('org.billing.action.' + (scheduled(p) ? 'scheduled' : act), { plan: planName(p.key) }) }}
                </button>
                @if (!orderable(p)) { <p class="err small" role="alert">{{ t('org.billing.noPrice', { currency: currency() }) }}</p> }
                @else if (act === 'downgrade' && !scheduled(p)) { <p class="muted small">{{ t('org.billing.downgradeNote') }}</p> }
                @else if (act === 'keep') { <p class="muted small" data-test="keep-note">{{ t('org.billing.keepNote') }}</p> }
              }
              @if (paid() && p.key !== current() && overProjects(p.projects)) { <p class="muted small" [attr.data-test]="'projects-note-' + p.key">{{ t('org.billing.projectsKept', { n: projects(), max: p.projects!, plan: planName(p.key) }) }}</p> }
            </article>
          }
        </div></div>
        @if (catalog()?.taxEnabled) { <p class="muted small" data-test="tax-note">{{ t('org.billing.taxNote') }}</p> }
        @if (plannedNames(); as names) { <p class="muted small" data-test="planned-modules">{{ t('org.billing.plannedNote', { names }) }}</p> }
        @if (paid()) { <p class="muted small">{{ t('org.billing.freeNote') }}</p> }

        @if (owner()) {
          <div class="row">
            @if (b.cancelAtPeriodEnd && paid() && resumable()) {
              <button st-button variant="primary" type="button" data-test="resume" [loading]="busy() === 'resume'" [disabled]="!!busy()" (click)="resume()">{{ t('org.billing.resume') }}</button>
            }
            @if (b.hasCustomer) {
              <button st-button type="button" [loading]="busy() === 'portal'" [disabled]="!!busy()" (click)="portal()">{{ t('org.billing.manage') }}</button>
            }
          </div>
        }
      </section>
      @if (b.credits) { <st-organization-credits [orgId]="orgId()" [owner]="owner()" [credits]="b.credits" (changed)="reload()" /> }
      <st-confirm-sheet [open]="!!confirming()" (openChange)="$event || confirming.set(null)" [title]="t('org.billing.confirm.title')"
        [message]="confirming() ? confirmMessage(confirming()!) : ''"
        [confirmLabel]="t('org.billing.confirm.ok')" (confirmed)="confirmed()" />
    }
  `,
  styles: `
    h3 { font-size: var(--fs-15); margin-top: var(--sp-2); } h4 { font-size: var(--fs-15); margin: 0; }
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .err { color: var(--danger-text); }
    .usage { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .bar { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; margin-top: var(--sp-1); }
    .bar span { display: block; height: 100%; background: var(--primary); transition: width var(--dur-standard) var(--ease); }
    .bar[data-tone='warn'] span { background: var(--warning); } .bar[data-tone='danger'] span { background: var(--danger); }
    .plans-box { container-type: inline-size; }
    .plans { display: grid; gap: var(--sp-4); grid-template-columns: minmax(0, 1fr); align-items: stretch; }
    /* Never a card alone on its line: four plans go 1, 2 x 2, 4; three plans go 1, 3. */
    @container (min-width: 34rem) { .plans.four { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @container (min-width: 44rem) { .plans:not(.four) { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); } }
    @container (min-width: 60rem) { .plans.four { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
    .plan { display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); }
    .plan.is-current { border-color: var(--primary); }
    .price { font-size: 1.25rem; font-weight: 600; margin: 0; }
    .feat { list-style: none; margin: 0; padding: 0; display: grid; align-content: start; gap: var(--sp-1); font-size: var(--fs-14); flex: 1; }
    .feat li { padding-left: 1.25em; text-indent: -1.25em; } /* a wrapped line stays under the text, not under the tick */
    .feat li::before { content: '✓'; display: inline-block; width: 1.25em; text-indent: 0; color: var(--primary-text); }
    .seats { display: grid; gap: var(--sp-2); }
    .stepper { display: flex; gap: var(--sp-2); align-items: center; }
    .stepper input { width: 5rem; min-height: var(--hit); text-align: center; border: 1px solid var(--border-strong); border-radius: var(--r-control); background: var(--control-bg); color: var(--text); font: inherit; }
    .total { margin: 0; display: flex; justify-content: space-between; align-items: baseline; gap: var(--sp-3); }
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
  protected readonly busy = signal<SoldPlan | 'portal' | 'resume' | null>(null);
  protected readonly currency = signal('');
  /** A change that is invoiced at once, waiting for the owner's confirmation. */
  protected readonly confirming = signal<SoldPlan | null>(null);
  protected readonly seats = signal(3);
  protected readonly maxSeats = MAX_SEATS;
  protected readonly tone = billingTone;
  /** The owner has edited the seats: a reload (return from Stripe) must not wipe them. */
  private touched = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private gone = false;

  protected readonly ready = computed(() => !!this.data() && !!this.catalog());
  protected readonly on = computed(() => !!this.data()?.enabled && !!this.catalog()?.enabled);
  protected readonly paid = computed(() => PAID_STATUSES.includes(this.data()?.status ?? ''));
  /** Plan of the live subscription; free without one (or on an older server). */
  protected readonly current = computed<PlanKey>(() => (this.paid() ? this.data()?.billingPlan ?? 'free' : 'free'));
  protected readonly usage = computed<UsageRow[]>(() => [...usageRows(this.data()?.usage, this.data()?.limits), projectsRow(this.data()?.usage?.projects, this.data()?.projectLimit)].filter((r): r is UsageRow => !!r));
  protected readonly projects = computed(() => this.data()?.usage?.projects ?? 0);
  /** The plans on sale, plus the organization's own (or next) plan when it was taken off sale. */
  protected readonly plans = computed<CatalogPlan[]>(() => PLAN_ORDER.map((k) => planOf(this.catalog(), k) ?? this.data()?.unlistedPlans?.find((p) => p.key === k)).filter((p): p is CatalogPlan => !!p));
  protected readonly floor = computed(() => seatFloor(this.data()?.minSeats, this.data()?.members));
  protected readonly currencyOptions = computed(() => {
    const list = new Set([...(this.catalog()?.currencies ?? []), ...(this.currency() ? [this.currency()] : [])]);
    return [...list].map((value) => ({ value, label: value.toUpperCase() }));
  });
  protected readonly totalLabel = computed(() => {
    const total = planTotal(planOf(this.catalog(), 'enterprise'), this.currency(), this.seats());
    return total == null ? '—' : this.t('org.billing.perMonth', { price: formatMoney(this.i18n.lang(), this.currency(), total) });
  });
  /** A subscription that ends at the period end can be resumed, whatever else is chosen: only for the sold plans. */
  protected readonly resumable = computed(() => this.current() !== 'free');

  constructor() {
    effect(() => { const id = this.orgId(); untracked(() => { this.touched = false; void this.load(id); }); });
    inject(DestroyRef).onDestroy(() => { this.gone = true; clearTimeout(this.timer); });
    // Back from Stripe Checkout: confirm, drop the query parameter, and look again until the subscription is there (the webhook can be late).
    const back = this.route.snapshot.queryParamMap.get('billing');
    if (back === 'success' || back === 'cancel') {
      this.toasts.show(this.t(back === 'success' ? 'org.billing.success' : 'org.billing.cancelled'), back === 'success' ? 'success' : 'info');
      if (back === 'success') this.awaitWebhook(WEBHOOK_TRIES);
      void this.router.navigate([], { queryParams: { billing: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  /** Reads the status every few seconds until the plan is paid, for half a minute at most; the card on screen is only replaced then. */
  private awaitWebhook(tries: number): void {
    if (!tries || this.gone) return;
    this.timer = setTimeout(async () => {
      if (this.paid()) return;
      const id = this.orgId();
      const b = await firstValueFrom(this.api.billing(id)).catch(() => null);
      if (id !== this.orgId() || !b || !PAID_STATUSES.includes(b.status)) { this.awaitWebhook(tries - 1); return; }
      await this.load(id); void this.ent.refresh(id);
    }, WEBHOOK_WAIT_MS);
  }

  protected reload() { void this.load(this.orgId()); }

  protected async load(id: string) {
    this.failed.set(false);
    try {
      const [b, c] = await Promise.all([firstValueFrom(this.api.billing(id)), firstValueFrom(this.api.billingCatalog())]);
      if (id !== this.orgId()) return;
      this.data.set(b); this.catalog.set(c);
      this.currency.set(b.currency || c.defaultCurrency || '');
      // Seats: what is paid (or the floor); never below the floor even if the members grew since.
      if (!this.touched) this.seats.set(clampSeats(b.seats ?? this.floor(), this.floor()));
      else this.seats.update((n) => clampSeats(n, this.floor()));
    } catch {
      if (id === this.orgId()) { this.data.set(null); this.catalog.set(null); this.failed.set(true); }
    }
  }

  protected setSeats(v: unknown, ev?: Event) {
    this.touched = true;
    const n = clampSeats(v, this.floor());
    this.seats.set(n);
    if (ev) (ev.target as HTMLInputElement).value = String(n); // typed junk ("abc", 1, 2.7) shows the corrected value
  }

  protected planName(key: PlanKey) { return this.t('org.billing.plan.' + key); }
  protected action(plan: SoldPlan): PlanAction { return planAction(plan, this.current(), this.paid(), this.data()?.seats ?? null, this.seats(), !!this.data()?.pendingChange); }
  protected priced(p: CatalogPlan) { return p.prices[this.currency()] != null; }
  /**
   * The subscription line is on this plan (the scheduled one, else the plan paid for): seat changes, keep and resume reuse the line's own
   * price, so they work even when the operator took that price off sale.
   */
  protected holds(p: CatalogPlan) {
    const pc = this.data()?.pendingChange;
    return this.paid() && p.key === (pc?.plan ?? this.current());
  }
  /** Already planned for the end of the period: nothing left to choose on that card. */
  protected scheduled(p: CatalogPlan) { return this.paid() && p.key !== this.current() && this.data()?.pendingChange?.plan === p.key; }
  protected overProjects(max: number | null | undefined) { return max != null && this.projects() > max; }
  protected orderable(p: CatalogPlan) { return this.priced(p) || this.holds(p); }
  protected moduleLabel(m: string) { return this.t('premium.module.' + m); }
  protected plannedNames() { return upcomingModules(this.catalog()).map((m) => this.moduleLabel(m)).join(', '); }
  protected moduleList(key: PlanKey) { return extraModules(this.catalog(), key); }
  protected upcomingList(key: PlanKey) { return extraModules(this.catalog(), key, 'upcoming'); }
  protected priceLabel(p: CatalogPlan) {
    if (p.key === 'free') return this.t('org.billing.free');
    const price = p.prices[this.currency()];
    if (!price) return this.t(this.holds(p) ? 'org.billing.keptPrice' : 'org.billing.noPrice', { currency: this.currency() });
    return this.t(price.perSeat ? 'org.billing.perSeatMonth' : 'org.billing.perMonth', { price: formatMoney(this.i18n.lang(), this.currency(), price.unitAmount) });
  }
  protected quota(limits: Limits, key: 'events_per_month' | 'replay_sessions_per_month', msg: string) {
    const v = limits[key];
    return v == null ? this.t(msg + 'Unlimited') : this.t(msg, { n: this.i18n.number(v) });
  }
  protected replayStorage(limits: Limits) {
    const v = limits.replay_bytes_per_month;
    if (v == null) return this.t('org.billing.feat.storageUnlimited');
    return this.t('org.billing.feat.storage', { n: formatBytes(this.i18n.lang(), v) });
  }
  protected round(n: number) { return Math.round(n); }
  /** Events and sessions as numbers, replay storage in the unit that suits it. */
  protected used(r: UsageRow, value = r.used) {
    return r.key === 'replay_bytes' ? formatBytes(this.i18n.lang(), value) : this.i18n.number(value);
  }

  protected orderFor(plan: SoldPlan): BillingOrder {
    return plan === 'enterprise' ? { plan, currency: this.currency(), seats: this.seats() } : { plan, currency: this.currency() };
  }

  /** Subscribe (Stripe Checkout) or change the live subscription (no new payment page). */
  protected async choose(plan: SoldPlan) {
    const act = this.action(plan);
    if (this.busy() || act === 'current') return;
    // Money moves right away: say so first. Checkout (Stripe's own page) and changes that wait for the period end need no extra step.
    if (this.paid() && chargesNow(act, this.data()?.seats ?? null, this.seats())) { this.confirming.set(plan); return; }
    await this.apply(plan);
  }

  protected async confirmed() {
    const plan = this.confirming();
    this.confirming.set(null);
    if (plan) await this.apply(plan);
  }

  /** Confirmation text: with the new monthly price, or without it when the line keeps a price no longer in the catalog. */
  protected confirmMessage(plan: SoldPlan): string {
    if (planTotal(planOf(this.catalog(), plan), this.currency(), 1) == null) return this.t('org.billing.confirm.chargeKept', { plan: this.planName(plan) });
    return this.t('org.billing.confirm.charge', { plan: this.planName(plan), price: this.confirmPrice(plan) });
  }

  /** Monthly price the owner is about to pay, for the confirmation text. */
  protected confirmPrice(plan: SoldPlan): string {
    const total = planTotal(planOf(this.catalog(), plan), this.currency(), plan === 'enterprise' ? this.seats() : 1);
    return total == null ? '—' : this.t('org.billing.perMonth', { price: formatMoney(this.i18n.lang(), this.currency(), total) });
  }

  private async apply(plan: SoldPlan) {
    if (this.busy()) return;
    const order = this.orderFor(plan);
    await this.run(plan, async () => {
      if (this.paid()) return this.change(order);
      this.go((await firstValueFrom(this.api.checkout(this.orgId(), order))).url);
      return true;
    });
  }

  /**
   * Takes back a cancellation at the period end and nothing else: the plan and seats of the subscription line, which is the decrease
   * scheduled for the period end when there is one (sending the rights kept until then would call that decrease off).
   */
  protected async resume() {
    const pc = this.data()?.pendingChange;
    const scheduled = pc && pc.plan !== 'free' ? pc : null;
    const plan = scheduled?.plan ?? this.current();
    if (this.busy() || plan === 'free') return;
    const seats = scheduled ? scheduled.seats : this.data()?.seats;
    const order: BillingOrder = plan === 'enterprise' ? { plan, currency: this.currency(), seats: clampSeats(seats ?? this.floor(), this.floor()) } : { plan, currency: this.currency() };
    await this.run('resume', () => this.change(order));
  }

  private async change(order: BillingOrder) {
    const r = await firstValueFrom(this.api.updateSubscription(this.orgId(), order));
    if (r?.url && !r.url.startsWith(window.location.origin)) { this.go(r.url); return true; }
    this.toasts.show(this.t('org.billing.updated'), 'success');
    this.touched = false; await this.load(this.orgId()); void this.ent.refresh(this.orgId());
    return false;
  }

  protected async portal() {
    if (this.busy()) return;
    await this.run('portal', async () => { this.go((await firstValueFrom(this.api.billingPortal(this.orgId()))).url); return true; });
  }

  /** Sends the browser to Stripe (replaced in tests). */
  protected go(url: string) { window.location.assign(url); }

  /** `call` resolves true when it sent the browser away (Stripe): the button then stays busy until the page unloads. */
  private async run(key: SoldPlan | 'portal' | 'resume', call: () => Promise<boolean | void>) {
    this.busy.set(key);
    let left = false;
    try { left = !!(await call()); }
    catch (e) { this.toasts.show(this.failMessage(e), 'error'); }
    if (!left) this.busy.set(null);
  }

  private failMessage(e: unknown): string { return refusalText(this.t, e) ?? this.t('org.billing.failed'); }
}
