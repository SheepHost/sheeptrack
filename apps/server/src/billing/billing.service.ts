import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { defaultPlanId, UsageService, usagePeriod } from '../core/usage.service.js';
import { RefusedException } from '../core/refused.exception.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  asPlanKey, entitlementsOf, exceedsPaid, HIDDEN_WITHOUT_PRICE, isModuleKey, isSoldPlan, LEGACY_PROJECT_PRODUCT, MAX_SEATS, MIN_SEATS, PAID, pickLimits, PLAN_KEYS, LEGACY_PREMIUM_MODULES,
  PLAN_MODULES, PLAN_PROJECTS, PLAN_UPCOMING, planRank, retainedDeadline, SOLD_PLANS, SOLD_PLANS_TEXT, type PlanKey, type SoldPlan,
} from './catalog.js';
import { CreditsService } from './credits.service.js';
import { billingLockKey, EntitlementsService } from './entitlements.service.js';
import { quotaAlerts } from './quota-alerts.js';
import { checkoutTax, StripeError, stripeRequest } from './stripe.js';

export { PAID } from './catalog.js';

/** A subscription that will keep charging: paid status and not set to end at the period end. */
export const renewing = (o: { stripeSubscriptionId: string | null; billingStatus: string; cancelAtPeriodEnd: boolean }) =>
  !!o.stripeSubscriptionId && PAID.has(o.billingStatus) && !o.cancelAtPeriodEnd;

interface StripeItem { id: string; quantity?: number; price: { id: string }; current_period_end?: number }
interface StripeSubscription {
  id: string; customer: string; status: string; cancel_at_period_end: boolean; currency?: string; metadata?: Record<string, string>;
  current_period_end?: number; // pre-basil API versions
  items: { data: StripeItem[] };
  /** Set while a change waits for its payment (`payment_behavior: pending_if_incomplete`): `items` are still the old ones. */
  pending_update?: { expires_at?: number } | null;
  latest_invoice?: string | { id: string; hosted_invoice_url?: string | null } | null;
}
interface StripePrice {
  id: string; active: boolean; currency: string; type: string; unit_amount: number | null; billing_scheme?: string; tiers_mode?: string | null;
  recurring?: { interval: string; interval_count: number } | null;
}
interface StripeEvent { id: string; type: string; data: { object: { id: string; object: string; mode?: string | null; subscription?: string | null; client_reference_id?: string | null } } }

/** An order: a sold plan, a currency and, for Enterprise, the number of seats (default: the current members, at least MIN_SEATS). */
export interface OrderInput { plan?: string; currency?: string; seats?: number }
const METRICS = ['events', 'replay_sessions', 'replay_bytes', 'flag_evaluations'] as const;
const PRICE_TTL_MS = 3_600_000; // prices change rarely: re-read from Stripe hourly
const PRICE_RETRY_MS = 30_000; // after a failure, never hammer Stripe from the public catalog while it is down
const lockKey = billingLockKey;
const TERMINAL = new Set(['canceled', 'incomplete_expired']);

/** FR-ORG-14: Stripe Checkout for new subscriptions, subscription items for changes, webhook mirrors the subscription on the org. */
@Injectable()
export class BillingService {
  private readonly log = new Logger('Billing');
  private refreshing?: Promise<void>;
  private lastPriceFailure = 0;

  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService, private readonly usage: UsageService,
    private readonly credits?: CreditsService,
  ) {}

  get enabled() { return !!config.stripe && config.tenancyMode === 'multi'; }

  private cfg() {
    if (!this.enabled) throw new ServiceUnavailableException('Billing is not enabled on this instance');
    return config.stripe!;
  }

  /**
   * Operator plans an organization can pay for itself (a whole plan = one Stripe price). Such a plan is a special agreement: it is only
   * offered to the organization the operator assigned it to, never listed to anyone else (its name, price and limits are private).
   */
  async plans(assignedPlanId: string | null) {
    if (!assignedPlanId) return [];
    const rows = await this.prisma.plan.findMany({ where: { id: assignedPlanId, stripePriceId: { not: null } } });
    return rows.map((p) => ({ id: p.id, name: p.name, monthlyPriceCents: p.monthlyPriceCents, limits: p.limits, features: p.features }));
  }

  // ---- catalog ----

  /**
   * Reads currency and amount of the catalog prices from Stripe (never typed in). Rows never read block the caller (first start),
   * stale ones refresh in the background; a Stripe failure keeps what is stored.
   */
  async refreshPrices(force = false): Promise<void> {
    if (!this.enabled) return;
    if (this.refreshing) return this.refreshing;
    // A removed price is never sold again: no need to read it (and `active` must stay false).
    const rows = await this.prisma.billingPrice.findMany({ where: { removedAt: null, ...(force ? {} : { OR: [{ refreshedAt: null }, { refreshedAt: { lt: new Date(Date.now() - PRICE_TTL_MS) } }] }) } });
    if (!rows.length || (!force && Date.now() - this.lastPriceFailure < PRICE_RETRY_MS)) return;
    const cfg = config.stripe!;
    const run = (async () => {
      for (const row of rows) {
        try {
          const p = await stripeRequest<StripePrice>(cfg, 'GET', `prices/${encodeURIComponent(row.stripePriceId)}`);
          const monthly = p.type === 'recurring' && p.recurring?.interval === 'month' && p.recurring.interval_count === 1;
          const flat = typeof p.unit_amount === 'number' && p.billing_scheme !== 'tiered' && !p.tiers_mode;
          if (p.active && (!monthly || !flat)) this.log.error(`price ${p.id}: only flat monthly prices can be sold, it is left out of the catalog`);
          // `removedAt: null`: a removal that lands while Stripe is being read is not undone by this write.
          await this.prisma.billingPrice.updateMany({
            where: { stripePriceId: row.stripePriceId, removedAt: null },
            data: { currency: p.currency.toLowerCase(), unitAmount: flat ? p.unit_amount : null, active: p.active && monthly && flat, refreshedAt: new Date() },
          });
        } catch (e) {
          this.lastPriceFailure = Date.now();
          this.log.warn(`price ${row.stripePriceId} not read from Stripe: ${(e as Error).message}`);
          if (e instanceof StripeError && e.status === 404) await this.prisma.billingPrice.update({ where: { stripePriceId: row.stripePriceId }, data: { active: false, refreshedAt: new Date() } }).catch(() => undefined);
        }
      }
    })().finally(() => { this.refreshing = undefined; });
    this.refreshing = run;
    if (force || rows.some((r) => r.refreshedAt === null)) await run; else void run.catch(() => undefined);
  }

  /**
   * GET /billing/catalog (public): the plans with their prices per currency (read from Stripe), allowances, included modules and
   * project cap (`projects: null` = unlimited). Enterprise prices are per seat (`perSeat`, `minSeats`). Without Stripe
   * (`enabled: false`) the prices are empty: nothing is for sale. Starter is left out until it has a price on sale: the pricing page
   * and the Plan tab never show a plan nobody can buy.
   */
  async catalog() {
    const { plans, ...rest } = await this.offer();
    return { ...rest, plans: plans.filter(listed) };
  }

  /** The catalog with every plan, listed or not (an organization may be on a plan that is no longer on sale). */
  private async offer() {
    await this.refreshPrices().catch((e: unknown) => this.log.warn(`price refresh failed: ${(e as Error).message}`));
    const s = await this.entitlements.settings();
    const products = await this.prisma.billingProduct.findMany({
      where: { active: true, kind: 'plan', key: { in: [...SOLD_PLANS] } }, orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      include: { prices: { where: { active: true, removedAt: null, currency: { not: null }, unitAmount: { not: null } }, orderBy: { createdAt: 'asc' } } },
    });
    const sellable = this.enabled;
    const plans = PLAN_KEYS.map((key) => {
      const product = products.find((p) => p.key === key);
      const prices: Record<string, { unitAmount: number; interval: 'month'; perSeat?: boolean; minSeats?: number }> = {};
      if (sellable && product) {
        for (const r of product.prices) { // newest active price of a currency wins
          prices[r.currency!] = { unitAmount: r.unitAmount!, interval: 'month', ...(key === 'enterprise' ? { perSeat: true, minSeats: MIN_SEATS } : {}) };
        }
      }
      return {
        key, name: key === 'free' ? 'Free' : product?.name ?? key, prices, limits: s[key],
        modules: [...PLAN_MODULES[key]] as string[], upcoming: [...PLAN_UPCOMING[key]] as string[], projects: PLAN_PROJECTS[key],
      };
    });
    const currencies = [...new Set(plans.flatMap((p) => Object.keys(p.prices)))].sort((a, b) => Number(a > b) - Number(a < b));
    return {
      enabled: this.enabled,
      defaultCurrency: currencies.includes(s.defaultCurrency) || !currencies.length ? s.defaultCurrency : currencies[0],
      currencies, plans,
      // Stripe Tax is on: the payment page asks for the billing address and adds the tax that applies (the pricing page says so).
      taxEnabled: sellable && s.taxEnabled,
    };
  }

  // ---- organization status ----

  async status(orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const now = new Date();
    const ent = entitlementsOf(o, now);
    const next = !!o.retainedUntil && o.retainedUntil > now ? entitlementsOf({ ...o, retainedUntil: null }, now) : null;
    const usage: Record<string, number> = {};
    for (const m of METRICS) usage[m] = await this.usage.current(orgId, m);
    usage.projects = await this.prisma.project.count({ where: { organizationId: orgId } });
    const seatsUsed = await this.entitlements.seatsUsed(orgId);
    const cat = await this.offer();
    const limits = await this.entitlements.limitsFor(o);
    const own = [ent.plan, next?.plan];
    return {
      enabled: this.enabled, plan: o.plan && { id: o.plan.id, name: o.plan.name, monthlyPriceCents: o.plan.monthlyPriceCents },
      status: o.billingStatus, currentPeriodEnd: o.currentPeriodEnd, cancelAtPeriodEnd: o.cancelAtPeriodEnd,
      hasCustomer: !!o.stripeCustomerId, plans: this.enabled ? await this.plans(o.planId) : [],
      billingPlan: ent.plan, seats: ent.seats, members: seatsUsed.members, invitations: seatsUsed.invitations, minSeats: MIN_SEATS,
      modules: ent.modules, currency: o.billingCurrency ?? cat.defaultCurrency,
      // A decrease is effective at the period end: what the organization will have then (null = no change scheduled).
      pendingChange: next && o.retainedUntil && (next.plan !== ent.plan || next.seats !== ent.seats) ? { plan: next.plan, seats: next.seats, effectiveAt: o.retainedUntil } : null,
      period: usagePeriod(), usage, limits: pickLimits(limits),
      // Projects the organization may have (null = unlimited); `usage.projects` may be above it after a move to a smaller plan.
      projectLimit: limits.projects ?? null,
      // Its current or next plan when the public catalog does not list it (no price on sale any more): the Plan tab still shows it.
      unlistedPlans: cat.plans.filter((p) => own.includes(p.key) && !listed(p)),
      // Quotas at 80 % or more this month (the dashboard banner; the same rule as the quota e-mails).
      alerts: quotaAlerts(usage, limits).map(({ metric, level }) => ({ metric, level })),
      // Extra usage paid with credit points (hosted offer only).
      credits: this.enabled && this.credits ? await this.credits.view(orgId) : null,
    };
  }

  // ---- checkout / change ----

  private async customerFor(orgId: string, email: string): Promise<string> {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (org.stripeCustomerId) return org.stripeCustomerId;
    // Idempotency key: two concurrent checkouts get the same customer back from Stripe.
    const c = await stripeRequest<{ id: string }>(cfg, 'POST', 'customers', { name: org.name, email, metadata: { org_id: orgId } }, `customer-${orgId}`);
    await this.prisma.organization.updateMany({ where: { id: orgId, stripeCustomerId: null }, data: { stripeCustomerId: c.id } });
    return (await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).stripeCustomerId!;
  }

  /**
   * Validates an order against the catalog: a sold plan, a currency the catalog offers, a price for the plan in that currency and,
   * for Enterprise, a seat count of at least MIN_SEATS and at least the current members (a seat is a member of the organization).
   * Starter and Premium are a single, non-seat line: the quantity is always 1.
   */
  private async resolveOrder(orgId: string, input: OrderInput, fallbackCurrency?: string | null): Promise<{ plan: SoldPlan; currency: string; seats: number; price: string }>;
  /** `change`: the price may be missing (null) when the plan has none on sale; the caller may then keep the subscription's own price. */
  private async resolveOrder(orgId: string, input: OrderInput, fallbackCurrency: string | null | undefined, opts: { change: true }): Promise<{ plan: SoldPlan; currency: string; seats: number; price: string | null }>;
  private async resolveOrder(orgId: string, input: OrderInput, fallbackCurrency?: string | null, opts: { change?: boolean } = {}) {
    if (!isSoldPlan(input.plan)) throw new BadRequestException(`Unknown plan "${String(input.plan)}" (${SOLD_PLANS_TEXT})`);
    const plan = input.plan;
    const cat = await this.catalog();
    const currency = (input.currency ?? fallbackCurrency ?? cat.defaultCurrency).toLowerCase();
    // A change keeps the subscription's currency (checked by the caller): it may no longer be on sale for new customers.
    if (!opts.change && !cat.currencies.includes(currency)) throw new BadRequestException(`Currency "${currency}" is not offered (available: ${cat.currencies.join(', ') || 'none'})`);
    const row = await this.prisma.billingPrice.findFirst({ where: { active: true, removedAt: null, currency, unitAmount: { not: null }, productKey: plan, product: { active: true } }, orderBy: { createdAt: 'desc' } });
    if (!row && !opts.change) throw new BadRequestException(`Plan "${plan}" has no price in ${currency}`);
    let seats = 1;
    if (plan === 'enterprise') {
      const { members } = await this.entitlements.seatsUsed(orgId);
      seats = input.seats ?? Math.max(MIN_SEATS, members);
      if (!Number.isInteger(seats) || seats < MIN_SEATS) throw new BadRequestException(`The Enterprise plan needs at least ${MIN_SEATS} seats`);
      if (seats > MAX_SEATS) throw new BadRequestException(`At most ${MAX_SEATS} seats per order`);
      if (seats < members) throw new RefusedException(409, 'seats_below_members', `This organization has ${members} members: it needs at least ${members} seats (remove members first to go lower)`, { members });
    }
    return { plan, currency, seats, price: row?.stripePriceId ?? null };
  }

  /** Refuses a new Checkout while the organization already has, or is about to have, a subscription (or is being deleted). */
  private assertCanSubscribe(org: { stripeSubscriptionId: string | null; billingStatus: string; deletionRequestedAt: Date | null }, hint: string) {
    if (org.deletionRequestedAt) throw new RefusedException(409, 'deletion_scheduled', 'This organization is scheduled for deletion: cancel the deletion before subscribing');
    // A second Checkout would create a second, parallel subscription: changes go through the billing page.
    if (org.stripeSubscriptionId && PAID.has(org.billingStatus)) throw new RefusedException(409, 'subscription_active', `A subscription is already active: change it from ${hint}`);
    // `incomplete` = a Checkout still being paid (3-D Secure): a second session would end with two subscriptions billing the same customer.
    // Someone who abandoned the 3-D Secure step cannot start over until Stripe expires it (`incomplete_expired`, within 24 hours): say so.
    if (org.stripeSubscriptionId && org.billingStatus === 'incomplete') {
      throw new RefusedException(409, 'payment_pending', 'A subscription payment is still pending (an unfinished card confirmation, for example): complete or cancel it from the billing portal. If you abandoned it, it expires on its own within 24 hours and you can then subscribe again');
    }
  }

  /** Expires the Checkout sessions of a customer that nobody has paid yet, so that only the newest one can ever become a subscription. */
  private async expireOpenSessions(cfg: NonNullable<typeof config.stripe>, customer: string, strict: boolean) {
    try {
      let after: string | undefined;
      for (let page = 0; page < 10; page++) {
        const list = await stripeRequest<{ data: { id: string }[]; has_more?: boolean }>(cfg, 'GET', 'checkout/sessions', { customer, status: 'open', limit: 100, ...(after ? { starting_after: after } : {}) });
        for (const s of list.data) await stripeRequest(cfg, 'POST', `checkout/sessions/${encodeURIComponent(s.id)}/expire`);
        if (!list.has_more || !list.data.length) return;
        after = list.data[list.data.length - 1].id;
      }
    } catch (e) {
      if (e instanceof StripeError && e.status === 404) return; // customer or session already gone
      if (strict) throw e;
      this.log.warn(`open checkout sessions of ${customer} not expired: ${(e as Error).message}`); // the webhook still refuses a second paid subscription
    }
  }

  /**
   * Starts a Checkout under the organization's billing lock, so two requests (or a request racing a webhook) cannot both pass the
   * "no subscription yet" check: the guard is re-read under the lock, older unpaid sessions are expired, then the session is created.
   */
  private async startCheckout(orgId: string, email: string, hint: string, create: (customer: string) => Promise<{ url: string }>) {
    const cfg = this.cfg();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(orgId)}))`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      this.assertCanSubscribe(org, hint);
      const customer = await this.customerFor(orgId, email);
      await this.expireOpenSessions(cfg, customer, false);
      return create(customer);
    }, { maxWait: 10_000, timeout: 60_000 });
  }

  async checkout(orgId: string, order: OrderInput, userId: string) {
    const cfg = this.cfg();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    this.assertCanSubscribe(org, 'the billing page'); // early answer; checked again under the lock
    const o = await this.resolveOrder(orgId, order, org.billingCurrency);
    if (org.billingCurrency && org.billingCurrency !== o.currency) throw new ConflictException(`This organization is billed in ${org.billingCurrency}: Stripe does not allow another currency on the same customer`);
    const back = `${config.publicUrl}/organization`;
    const tax = checkoutTax((await this.entitlements.settings()).taxEnabled);
    const s = await this.startCheckout(orgId, user.email, 'the billing page', (customer) => stripeRequest<{ url: string }>(cfg, 'POST', 'checkout/sessions', {
      mode: 'subscription', customer, client_reference_id: orgId,
      line_items: [{ price: o.price, quantity: o.seats }],
      subscription_data: { metadata: { org_id: orgId } }, allow_promotion_codes: true,
      success_url: `${back}?billing=success`, cancel_url: `${back}?billing=cancel`, ...tax,
    }).catch(checkoutFailed));
    await this.audit.log(orgId, `user:${user.id}`, 'billing.checkout', orgId, { plan: o.plan, currency: o.currency, seats: o.seats });
    return { url: s.url };
  }

  /** Legacy: subscribes to a whole operator plan (one Stripe price per plan), only the one the operator assigned to this organization. */
  async checkoutPlan(orgId: string, planId: string, userId: string) {
    const cfg = this.cfg();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    const plan = org.planId === planId ? await this.prisma.plan.findUnique({ where: { id: planId } }) : null;
    // Same answer for a plan that does not exist and one assigned to someone else: the special plans of others stay unknown.
    if (!plan?.stripePriceId) throw new NotFoundException('Plan not offered for self-serve subscription');
    this.assertCanSubscribe(org, 'the billing portal');
    const back = `${config.publicUrl}/organization`;
    const priceId = plan.stripePriceId;
    const tax = checkoutTax((await this.entitlements.settings()).taxEnabled);
    const s = await this.startCheckout(orgId, user.email, 'the billing portal', (customer) => stripeRequest<{ url: string }>(cfg, 'POST', 'checkout/sessions', {
      mode: 'subscription', customer, client_reference_id: orgId, line_items: [{ price: priceId, quantity: 1 }],
      subscription_data: { metadata: { org_id: orgId } }, allow_promotion_codes: true,
      success_url: `${back}?billing=success`, cancel_url: `${back}?billing=cancel`, ...tax,
    }).catch(checkoutFailed));
    await this.audit.log(orgId, `user:${user.id}`, 'billing.checkout', plan.id, { plan: plan.name });
    return { url: s.url };
  }

  /**
   * PATCH /billing/subscription: moves the live subscription to a plan and, for Enterprise, a seat count. Serialized per organization,
   * like the webhook, and decided against what the current period is already paid for (`entitlementsOf`, kept rights included):
   *  - up to the paid level (a smaller plan, fewer seats, or back up after such a decrease, or an old subscription moving to
   *    the plan it already had): Stripe changes for the next invoice only, with no credit and no charge (`proration_behavior: none`),
   *    and the organization keeps what it paid for until the period end;
   *  - above the paid level (a larger plan, more seats than paid): invoiced at once, prorated, and granted only once that
   *    invoice is paid. `pending_if_incomplete` keeps the change pending at Stripe when the card needs a confirmation (3-D Secure) or
   *    is refused: nothing is granted, and the answer is the invoice page where the customer confirms or pays; the webhook grants the
   *    plan when Stripe applies the change, never before. If nobody pays, Stripe drops the change and the subscription stays as it was.
   *    When rights are kept from a decrease, the plan line first goes back to those kept rights (no charge), so that Stripe credits
   *    what was paid and not the lower price scheduled for the next period; that case needs the payment to succeed at once
   *    (`error_if_incomplete`), and the line goes back to the scheduled decrease when it does not.
   * Also resumes a subscription set to end at the period end. Lines of an older subscription (paid projects, modules) are replaced by
   * the plan line (set to 0 while a payment is pending, removed once it is applied).
   */
  async updateSubscription(orgId: string, order: OrderInput, userId: string) {
    const cfg = this.cfg();
    const org0 = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org0.stripeSubscriptionId || !PAID.has(org0.billingStatus)) throw new ConflictException('No active subscription: subscribe first');
    if (order.currency && org0.billingCurrency && order.currency.toLowerCase() !== org0.billingCurrency) {
      throw new ConflictException(`This subscription is billed in ${org0.billingCurrency}: the currency cannot change`);
    }
    const o = await this.resolveOrder(orgId, order, org0.billingCurrency, { change: true });
    if (org0.billingCurrency && org0.billingCurrency !== o.currency) throw new ConflictException(`This subscription is billed in ${org0.billingCurrency}: the currency cannot change`);
    const subId = org0.stripeSubscriptionId;
    const path = `subscriptions/${encodeURIComponent(subId)}`;
    const done = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(orgId)}))`;
      const org1 = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      if (org1.stripeSubscriptionId !== subId || !PAID.has(org1.billingStatus)) throw new RefusedException(409, 'subscription_changed', 'The subscription changed meanwhile: reload and try again');
      // Mirror the live subscription first (a portal change, a late webhook): the decision compares the order with what is paid.
      const synced = await this.apply(tx, cfg, orgId, subId).catch(rethrowStripe);
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      if (!synced || org.stripeSubscriptionId !== subId || !PAID.has(org.billingStatus)) throw new RefusedException(409, 'subscription_changed', 'The subscription changed meanwhile: reload and try again');
      const sub = synced.sub;
      const known = new Map((await tx.billingPrice.findMany()).map((p) => [p.stripePriceId, p.productKey]));
      let base: StripeItem | undefined; // the plan line to change in place
      const drop: StripeItem[] = []; // older lines (paid projects, modules, a second plan line): replaced by the plan line
      for (const it of sub.items.data) {
        const product = known.get(it.price.id);
        if (!product) {
          if (await tx.plan.findUnique({ where: { stripePriceId: it.price.id }, select: { id: true } })) throw new ConflictException('This subscription is a legacy plan: change it from the billing portal');
          continue; // unknown line: left untouched
        }
        if (!base && isSoldPlan(product)) base = it; else drop.push(it);
      }
      const haveSeats = base?.quantity ?? 1;
      const paid = entitlementsOf(org);
      // Price of the plan kept from a decrease, the one this customer paid (null: nothing kept, or rights that came from older lines).
      const line = { plan: asPlanKey(org.billingPlan), seats: org.billingSeats };
      const keptPrice = base && planRank(line.plan) < planRank(paid.plan) ? org.retainedPriceId : null;
      // Same plan (seats, resume, keep): the line keeps its own price, even one the operator took off sale, until the plan changes. Back
      // to the kept plan: the price it was paid at. Another plan moves the line to the price on sale.
      const price = base && known.get(base.price.id) === o.plan ? base.price.id : keptPrice && o.plan === paid.plan ? keptPrice : o.price;
      if (!price) throw new BadRequestException(`Plan "${o.plan}" has no price in ${o.currency}`);
      const grow = exceedsPaid(paid, o.plan, o.seats);
      const target: Record<string, unknown>[] = [];
      if (!base) target.push({ price, quantity: o.seats });
      else if (base.price.id !== price || haveSeats !== o.seats) target.push({ id: base.id, price, quantity: o.seats });
      if (!grow) {
        const items = [...target, ...drop.map((it) => ({ id: it.id, deleted: true }))];
        if (items.length || sub.cancel_at_period_end) {
          await stripeRequest(cfg, 'POST', path, { ...(items.length ? { items } : {}), cancel_at_period_end: false, proration_behavior: 'none' }).catch(rethrowStripe);
        }
        return { applied: await this.apply(tx, cfg, org.id, subId), synced };
      }
      // Rights kept from a decrease are above the plan line (Enterprise kept with a smaller plan or fewer seats scheduled, Premium kept
      // with Starter scheduled): put the line back to them first, without charge, so that the prorated invoice credits what was paid.
      // Always at the price that was paid: at the price on sale, a raise since then would credit money nobody received. When that price is
      // unknown the line is left as it is, and Stripe credits the smaller plan.
      const keptSeats = paid.plan === 'enterprise' && paid.seats !== null && (line.plan !== 'enterprise' || line.seats < paid.seats);
      const keptPlan = paid.plan !== 'enterprise' && planRank(line.plan) < planRank(paid.plan);
      const restorePrice = keptSeats && line.plan === 'enterprise' ? base?.price.id : keptSeats || keptPlan ? keptPrice : null;
      const restore = !!restorePrice;
      if (restore) await stripeRequest(cfg, 'POST', path, { items: [{ id: base!.id, price: restorePrice, quantity: keptSeats ? paid.seats : 1 }], proration_behavior: 'none' }).catch(rethrowStripe);
      let res: StripeSubscription;
      try {
        res = await stripeRequest<StripeSubscription>(cfg, 'POST', path, {
          items: [...target, ...drop.map((it) => (restore ? { id: it.id, deleted: true } : { id: it.id, quantity: 0 }))],
          // Only sent when there is a cancellation to undo: a pending update accepts few parameters.
          ...(sub.cancel_at_period_end ? { cancel_at_period_end: false } : {}), proration_behavior: 'always_invoice',
          payment_behavior: restore ? 'error_if_incomplete' : 'pending_if_incomplete', expand: ['latest_invoice'],
        });
      } catch (e) {
        if (restore) {
          // The payment did not go through: the scheduled decrease must stay as it was.
          await stripeRequest(cfg, 'POST', path, { items: [{ id: base!.id, price: base!.price.id, quantity: haveSeats }], proration_behavior: 'none' })
            .catch((err: unknown) => this.log.error(`subscription ${subId}: the scheduled decrease could not be put back after a failed upgrade: ${(err as Error).message}`));
          if (e instanceof StripeError && e.status === 402 && keptPlan) {
            throw new RefusedException(402, 'payment_failed_kept', `Payment failed or needs a card confirmation: ${e.message}. The ${paid.plan} plan is paid until the end of the period: go back to it first, without payment, then upgrade`, { plan: paid.plan });
          }
          if (e instanceof StripeError && e.status === 402) {
            throw new RefusedException(402, 'payment_failed_seats', `Payment failed or needs a card confirmation: ${e.message}. Seats already paid until the end of the period can be taken back without payment (choose ${paid.seats} seats), then add seats`, { seats: paid.seats ?? 0 });
          }
        }
        return rethrowStripe(e);
      }
      if (res.pending_update) {
        const invoice = typeof res.latest_invoice === 'object' ? res.latest_invoice?.hosted_invoice_url : null;
        await this.apply(tx, cfg, org.id, subId); // nothing changes until Stripe applies the update: the mirror stays as it was
        return { pending: invoice ?? null, synced };
      }
      return { applied: await this.apply(tx, cfg, org.id, subId), synced };
    }, { maxWait: 10_000, timeout: 60_000 });
    if (done.synced.changed) await this.audit.log(orgId, 'system:stripe', 'billing.subscription.sync', done.synced.subId, done.synced.meta);
    if ('pending' in done) {
      await this.audit.log(orgId, `user:${userId}`, 'billing.subscription.payment_pending', subId, { plan: o.plan, currency: o.currency, seats: o.seats });
      if (!done.pending) throw new RefusedException(402, 'payment_confirmation', 'The payment of this change needs a confirmation: complete it from the billing portal (open invoices)');
      return { url: done.pending };
    }
    if (done.applied?.changed) await this.audit.log(orgId, 'system:stripe', 'billing.subscription.sync', done.applied.subId, done.applied.meta);
    if (done.applied) await this.audit.log(orgId, `user:${userId}`, 'billing.subscription.update', subId, { plan: o.plan, currency: o.currency, seats: o.seats });
    return { url: `${config.publicUrl}/organization?billing=updated` };
  }

  async portal(orgId: string) {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org.stripeCustomerId) throw new NotFoundException('No billing account yet: subscribe first');
    const s = await stripeRequest<{ url: string }>(cfg, 'POST', 'billing_portal/sessions', { customer: org.stripeCustomerId, return_url: `${config.publicUrl}/organization` });
    return { url: s.url };
  }

  /**
   * Organization deletion: ends every subscription of the customer at once (the mirrored one and any other, such as one paid from a
   * Checkout that was still open) and expires open Checkout sessions, so nothing is charged after the data is gone. Runs under the
   * organization's billing lock. No-op without billing.
   */
  async cancelSubscription(orgId: string) {
    if (!this.enabled) return;
    const cfg = config.stripe!;
    const cancelled = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(orgId)}))`;
      const org = await tx.organization.findUnique({ where: { id: orgId }, select: { stripeCustomerId: true, stripeSubscriptionId: true, billingStatus: true } });
      if (!org) return [];
      const live = new Set<string>();
      if (org.stripeSubscriptionId && !TERMINAL.has(org.billingStatus)) live.add(org.stripeSubscriptionId);
      if (org.stripeCustomerId) {
        await this.expireOpenSessions(cfg, org.stripeCustomerId, true);
        let after: string | undefined;
        for (let page = 0; page < 50; page++) {
          const list = await stripeRequest<{ data: { id: string; status: string }[]; has_more?: boolean }>(cfg, 'GET', 'subscriptions', { customer: org.stripeCustomerId, status: 'all', limit: 100, ...(after ? { starting_after: after } : {}) })
            .catch((e: unknown) => { if (e instanceof StripeError && e.status === 404) return { data: [], has_more: false }; throw e; });
          for (const s of list.data) if (!TERMINAL.has(s.status)) live.add(s.id);
          if (!list.has_more || !list.data.length) break;
          after = list.data[list.data.length - 1].id;
        }
      }
      for (const id of live) {
        await stripeRequest(cfg, 'DELETE', `subscriptions/${encodeURIComponent(id)}`).catch((e: unknown) => {
          if (!(e instanceof StripeError && e.status === 404)) throw e; // already gone at Stripe
        });
      }
      return [...live];
    }, { maxWait: 10_000, timeout: 120_000 });
    for (const id of cancelled) await this.audit.log(orgId, 'system:stripe', 'billing.subscription.cancel', id, { reason: 'organization.deletion' });
  }

  // ---- webhook ----

  /** Verified webhook event. Always re-reads the subscription from Stripe, so out-of-order or replayed events converge. */
  async handle(event: StripeEvent) {
    const o = event.data.object;
    // Credit packs: one-off payments (mode `payment`). The session is read back from Stripe before anything is credited.
    if (this.credits && event.type.startsWith('checkout.session.') && o.object === 'checkout.session' && !o.subscription && o.mode !== 'subscription') {
      if (event.type === 'checkout.session.async_payment_failed') return this.credits.failSession(o.id);
      if (['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'].includes(event.type)) return this.credits.syncSession(o.id);
      return;
    }
    if (this.credits && event.type === 'charge.refunded' && o.object === 'charge') return this.credits.syncCharge(o.id);
    if (this.credits && event.type.startsWith('charge.dispute.') && o.object === 'dispute') return this.credits.syncDispute(o.id);
    if (event.type === 'checkout.session.completed' && o.subscription) return this.sync(o.subscription);
    if (event.type.startsWith('customer.subscription.')) return this.sync(o.id);
  }

  /**
   * Mirrors the subscription on its organization. Serialized per organization and re-read from Stripe under the lock: two webhooks
   * racing (`updated(active)` read before the cancellation, `deleted` written, then `updated` overwriting with `active`) would
   * otherwise leave a cancelled organization on its paid plan. The lock is transaction-scoped, so it is released on any failure.
   */
  async sync(subscriptionId: string) {
    const cfg = this.cfg();
    // Only to learn which organization this is: the state that gets written is read again under the lock.
    const probe = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(subscriptionId)}`);
    const found = await this.prisma.organization.findUnique({ where: { stripeCustomerId: probe.customer }, select: { id: true } });
    if (!found) { this.log.warn(`subscription ${probe.id}: no organization for customer ${probe.customer}`); return; }
    const applied = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(found.id)}))`;
      return this.apply(tx, cfg, found.id, subscriptionId);
    }, { maxWait: 10_000, timeout: 30_000 });
    if (applied?.changed) await this.audit.log(applied.orgId, 'system:stripe', 'billing.subscription.sync', applied.subId, applied.meta);
  }

  /**
   * The server is the only authority on plan and seats: whatever the Stripe portal (or the dashboard) did to the lines of a live
   * subscription is brought back to a valid order. One plan line only (the highest plan), Starter and Premium with quantity 1, Enterprise with a
   * quantity between max(MIN_SEATS, members) and MAX_SEATS. Corrections change the next invoice only (no proration). Lines of an
   * older offer and unknown prices are left alone, except old lines at quantity 0 (emptied by a paid plan change), which are removed.
   * `sub` is updated in place so the mirror reflects the corrected order. Nothing is sent while a change waits for its payment: any
   * update of the lines would make Stripe drop the change the customer is paying for.
   */
  private async enforceOrder(tx: Prisma.TransactionClient, cfg: NonNullable<typeof config.stripe>, orgId: string, sub: StripeSubscription) {
    if (sub.pending_update) return;
    const known = new Map((await tx.billingPrice.findMany()).map((p) => [p.stripePriceId, p.productKey]));
    const emptied = sub.items.data.filter((it) => { const k = known.get(it.price.id); return !!k && !isSoldPlan(k) && (it.quantity ?? 1) === 0; });
    const lines = sub.items.data.filter((it) => isSoldPlan(known.get(it.price.id)));
    const items: Record<string, unknown>[] = [];
    let top: StripeItem | undefined, want = 0, extra: StripeItem[] = [];
    if (lines.length) {
      const t = lines.reduce((best, it) => (planRank(known.get(it.price.id) as SoldPlan) > planRank(known.get(best.price.id) as SoldPlan) ? it : best));
      const { members } = await this.entitlements.seatsUsed(orgId);
      const raw = t.quantity ?? 1;
      want = known.get(t.price.id) === 'enterprise'
        ? Math.min(MAX_SEATS, Math.max(MIN_SEATS, members, Number.isInteger(raw) ? raw : Math.ceil(raw)))
        : 1;
      extra = lines.filter((it) => it !== t);
      if (raw !== want || extra.length) this.log.warn(`subscription ${sub.id}: lines outside the order rules (quantity ${raw}, ${extra.length} extra plan line(s)), restored to ${want}`);
      if (raw !== want) { items.push({ id: t.id, quantity: want }); top = t; }
    }
    const gone = [...extra, ...emptied];
    items.push(...gone.map((it) => ({ id: it.id, deleted: true })));
    if (!items.length) return;
    await stripeRequest(cfg, 'POST', `subscriptions/${encodeURIComponent(sub.id)}`, { items, proration_behavior: 'none' }).catch(rethrowStripe);
    if (top) top.quantity = want;
    sub.items.data = sub.items.data.filter((it) => !gone.includes(it));
  }

  /** Writes the subscription state on the organization. The caller holds the organization's billing lock. */
  private async apply(tx: Prisma.TransactionClient, cfg: NonNullable<typeof config.stripe>, orgId: string, subscriptionId: string) {
    const sub = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(subscriptionId)}`);
    const org = await tx.organization.findUnique({ where: { id: orgId } });
    if (!org || sub.customer !== org.stripeCustomerId) { this.log.warn(`subscription ${sub.id}: customer ${sub.customer} no longer matches organization ${orgId}`); return; }
    if (org.stripeSubscriptionId && org.stripeSubscriptionId !== sub.id && PAID.has(org.billingStatus)) {
      // The organization already has its subscription: another live one on the same customer (a second Checkout paid) is ended, never mirrored.
      const mirrored = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(org.stripeSubscriptionId)}`).catch((e: unknown) => {
        if (e instanceof StripeError && e.status === 404) return null; // gone: the new one is the real one
        throw e;
      });
      if (mirrored && PAID.has(mirrored.status) && (PAID.has(sub.status) || sub.status === 'incomplete')) {
        this.log.warn(`subscription ${sub.id}: organization ${org.id} already has ${org.stripeSubscriptionId}, ending the extra one`);
        await stripeRequest(cfg, 'DELETE', `subscriptions/${encodeURIComponent(sub.id)}`, { invoice_now: true, prorate: true }).catch((e: unknown) => {
          if (!(e instanceof StripeError && e.status === 404)) throw e;
        });
        await this.audit.log(org.id, 'system:stripe', 'billing.subscription.duplicate_cancel', sub.id, { kept: org.stripeSubscriptionId });
      }
      if (mirrored && PAID.has(mirrored.status)) return; // an older subscription of the same customer must not overwrite the current one
    }
    const paid = PAID.has(sub.status);
    if (paid) await this.enforceOrder(tx, cfg, org.id, sub);
    // Every line is classified: plan price → that plan (Enterprise: quantity = seats), an older project or module price → Premium (or
    // Enterprise for sso / audit_log_advanced) with no seat cap, legacy operator plan price → that plan, anything else grants nothing.
    const known = new Map((await tx.billingPrice.findMany()).map((p) => [p.stripePriceId, p.productKey]));
    let tier = 'free' as PlanKey, seats = 0, legacy: { id: string } | null = null;
    const raise = (p: PlanKey) => { if (planRank(p) > planRank(tier)) tier = p; };
    for (const it of sub.items.data) {
      const product = known.get(it.price.id), qty = Math.max(0, it.quantity ?? 1);
      if (product === 'starter' || product === 'premium') { if (qty > 0) raise(product); }
      else if (product === 'enterprise') { if (qty > 0) { raise('enterprise'); seats += qty; } }
      else if (product === LEGACY_PROJECT_PRODUCT) { if (qty > 0) raise('premium'); }
      else if (product && isModuleKey(product)) { if (qty > 0) raise(LEGACY_PREMIUM_MODULES.includes(product) ? 'premium' : 'enterprise'); }
      else {
        const plan = await tx.plan.findUnique({ where: { stripePriceId: it.price.id }, select: { id: true } });
        if (plan) legacy ??= plan; else if (paid) this.log.error(`subscription ${sub.id}: price ${it.price.id} matches no plan or product, nothing granted for it`);
      }
    }
    const current = org.planId ? await tx.plan.findUnique({ where: { id: org.planId }, select: { stripePriceId: true } }) : null;
    // A plan assigned by the operator (no Stripe price) is kept; a plan that came from a Stripe price never outlives its subscription line.
    const planId = paid && legacy ? legacy.id : current && !current.stripePriceId && !legacy ? org.planId : await defaultPlanId(tx);
    const item = sub.items.data[0];
    const periodEnd = item?.current_period_end ?? sub.current_period_end;
    const periodEndAt = periodEnd ? new Date(periodEnd * 1000) : null;
    const nextPlan: PlanKey = paid ? tier : 'free';
    const nextSeats = nextPlan === 'enterprise' ? seats : 0;
    // The price of the plan line (null when the plan comes from the lines of an older offer: no single price stands for it).
    const nextPrice = (paid && sub.items.data.find((it) => known.get(it.price.id) === nextPlan && (it.quantity ?? 1) > 0)?.price.id) || null;
    // Decrease (a smaller plan, fewer seats) while paid: effective at the period end, the organization keeps what it paid for until then.
    const before = entitlementsOf(org);
    const keptRunning = planRank(before.plan) > planRank(asPlanKey(org.billingPlan)); // a decrease was already scheduled: its price stays
    const seatsDown = before.plan === 'enterprise' && nextPlan === 'enterprise' && nextSeats > 0 && (before.seats === null || before.seats > nextSeats);
    const decrease = paid && !!periodEndAt && periodEndAt.getTime() > Date.now() && (planRank(before.plan) > planRank(nextPlan) || seatsDown);
    await tx.organization.update({
      where: { id: org.id },
      data: {
        planId, stripeSubscriptionId: sub.id, billingStatus: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, currentPeriodEnd: periodEndAt,
        billingPlan: nextPlan, billingSeats: nextSeats, billingPriceId: nextPrice, billingCurrency: sub.currency?.toLowerCase() ?? org.billingCurrency,
        // A retention already running keeps its deadline (the end of the period paid for): a later event never stretches it.
        retainedPlan: decrease ? before.plan : null, retainedSeats: decrease ? before.seats ?? 0 : 0, retainedUntil: decrease ? retainedDeadline(org.retainedUntil, periodEndAt!) : null,
        retainedPriceId: decrease ? (keptRunning ? org.retainedPriceId : org.billingPriceId) : null,
      },
    });
    const changed = planId !== org.planId || sub.status !== org.billingStatus || nextPlan !== org.billingPlan || nextSeats !== org.billingSeats;
    // Audited by the caller once the transaction (and its lock on the organization row) is over.
    return { orgId: org.id, subId: sub.id, changed, meta: { status: sub.status, planId, billingPlan: nextPlan, seats: nextSeats }, sub };
  }
}

/** Shown by the public catalog: every plan, except the ones that wait for a price on sale. */
const listed = (p: { key: PlanKey; prices: object }) => !HIDDEN_WITHOUT_PRICE.has(p.key) || Object.keys(p.prices).length > 0;

/**
 * Stripe refused to create a payment page: a setup problem of the seller's Stripe account (Stripe Tax switched on here but not set up in
 * Stripe, a price archived at Stripe…), never the customer's. Logged in full for the operator; the customer gets a 502 that says so.
 */
function checkoutFailed(e: unknown): never {
  if (e instanceof StripeError) {
    new Logger('Billing').error(`Stripe refused the Checkout session: ${e.message} (check the Stripe account setup, and Stripe Tax if it is switched on in Administration > Billing)`);
    throw new BadGatewayException('The payment page could not be created. Please try again later or contact the instance operator.');
  }
  throw e;
}

/** Stripe errors from a user-triggered change: a refused card is a 402, anything else a 502 (not our bug, not the user's). */
function rethrowStripe(e: unknown): never {
  if (e instanceof StripeError) {
    if (e.status === 404) throw new NotFoundException('Subscription not found at Stripe');
    if (e.status === 402) throw new RefusedException(402, 'payment_failed', `Payment failed: ${e.message}`);
    throw new BadGatewayException(`Stripe refused the change: ${e.message}`);
  }
  throw e;
}
