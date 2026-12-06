import { BadGatewayException, BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { defaultPlanId, UsageService, usagePeriod } from '../core/usage.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { BILLING_MODULE_KEYS, entitlementsOf, isModuleKey, PAID, PROJECT_PRODUCT, pickLimits, type BillingModuleKey } from './catalog.js';
import { EntitlementsService } from './entitlements.service.js';
import { StripeError, stripeRequest } from './stripe.js';

export { PAID } from './catalog.js';

/** A subscription that will keep charging: paid status and not set to end at the period end. */
export const renewing = (o: { stripeSubscriptionId: string | null; billingStatus: string; cancelAtPeriodEnd: boolean }) =>
  !!o.stripeSubscriptionId && PAID.has(o.billingStatus) && !o.cancelAtPeriodEnd;

interface StripeItem { id: string; quantity?: number; price: { id: string }; current_period_end?: number }
interface StripeSubscription {
  id: string; customer: string; status: string; cancel_at_period_end: boolean; currency?: string; metadata?: Record<string, string>;
  current_period_end?: number; // pre-basil API versions
  items: { data: StripeItem[] };
}
interface StripePrice {
  id: string; active: boolean; currency: string; type: string; unit_amount: number | null; billing_scheme?: string; tiers_mode?: string | null;
  recurring?: { interval: string; interval_count: number } | null;
}
interface StripeEvent { id: string; type: string; data: { object: { id: string; object: string; subscription?: string | null; client_reference_id?: string | null } } }

export interface OrderInput { currency?: string; paidProjects?: number; modules?: string[] }
const METRICS = ['events', 'replay_sessions', 'replay_bytes', 'flag_evaluations'] as const;
const PRICE_TTL_MS = 3_600_000; // prices change rarely: re-read from Stripe hourly
const PRICE_RETRY_MS = 30_000; // after a failure, never hammer Stripe from the public catalog while it is down
const lockKey = (orgId: string) => `sheeptrack.billing.${orgId}`;

/** FR-ORG-14: Stripe Checkout for new subscriptions, subscription items for changes, webhook mirrors the subscription on the org. */
@Injectable()
export class BillingService {
  private readonly log = new Logger('Billing');
  private refreshing?: Promise<void>;
  private lastPriceFailure = 0;

  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService, private readonly usage: UsageService,
  ) {}

  get enabled() { return !!config.stripe && config.tenancyMode === 'multi'; }

  private cfg() {
    if (!this.enabled) throw new ServiceUnavailableException('Billing is not enabled on this instance');
    return config.stripe!;
  }

  /** Legacy self-serve plans (a whole plan = one Stripe price), cheapest first. */
  async plans() {
    const rows = await this.prisma.plan.findMany({ where: { stripePriceId: { not: null } }, orderBy: [{ monthlyPriceCents: 'asc' }, { name: 'asc' }] });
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
    const rows = await this.prisma.billingPrice.findMany({ where: force ? {} : { OR: [{ refreshedAt: null }, { refreshedAt: { lt: new Date(Date.now() - PRICE_TTL_MS) } }] } });
    if (!rows.length || (!force && Date.now() - this.lastPriceFailure < PRICE_RETRY_MS)) return;
    const cfg = config.stripe!;
    const run = (async () => {
      for (const row of rows) {
        try {
          const p = await stripeRequest<StripePrice>(cfg, 'GET', `prices/${encodeURIComponent(row.stripePriceId)}`);
          const monthly = p.type === 'recurring' && p.recurring?.interval === 'month' && p.recurring.interval_count === 1;
          const flat = typeof p.unit_amount === 'number' && p.billing_scheme !== 'tiered' && !p.tiers_mode;
          if (p.active && (!monthly || !flat)) this.log.error(`price ${p.id}: only flat monthly prices can be sold, it is left out of the catalog`);
          await this.prisma.billingPrice.update({
            where: { stripePriceId: row.stripePriceId },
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

  /** GET /billing/catalog (public): what is for sale, in which currencies, and what the free allowance and a paid project include. */
  async catalog() {
    await this.refreshPrices().catch((e: unknown) => this.log.warn(`price refresh failed: ${(e as Error).message}`));
    const s = await this.entitlements.settings();
    const products = await this.prisma.billingProduct.findMany({
      where: { active: true }, orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      include: { prices: { where: { active: true, currency: { not: null }, unitAmount: { not: null } }, orderBy: { createdAt: 'asc' } } },
    });
    const sellable = this.enabled;
    const pricesOf = (p: (typeof products)[number]) => {
      const out: Record<string, { unitAmount: number }> = {};
      if (sellable) for (const r of p.prices) out[r.currency!] = { unitAmount: r.unitAmount! }; // newest active price of a currency wins
      return out;
    };
    const project = products.find((p) => p.key === PROJECT_PRODUCT);
    const projectPrices = Object.fromEntries(Object.entries(project ? pricesOf(project) : {}).map(([c, v]) => [c, { unitAmount: v.unitAmount, interval: 'month' as const }]));
    const modules = products.filter((p) => p.kind === 'module' && isModuleKey(p.key))
      .map((p) => ({ key: p.key, name: p.name, description: p.description, prices: pricesOf(p) }));
    const currencies = [...new Set([...Object.keys(projectPrices), ...modules.flatMap((m) => Object.keys(m.prices))])].sort();
    return {
      enabled: this.enabled,
      defaultCurrency: currencies.includes(s.defaultCurrency) || !currencies.length ? s.defaultCurrency : currencies[0],
      currencies,
      free: { projects: 1 as const, limits: s.free },
      project: { prices: projectPrices, limitsPerProject: s.perProject },
      modules,
    };
  }

  // ---- organization status ----

  async status(orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const now = new Date();
    const ent = entitlementsOf(o, now);
    const pending = !!o.retainedUntil && o.retainedUntil > now && entitlementsOf({ ...o, retainedUntil: null }, now);
    const usage: Record<string, number> = {};
    for (const m of METRICS) usage[m] = await this.usage.current(orgId, m);
    usage.projects = await this.prisma.project.count({ where: { organizationId: orgId } });
    const cat = await this.catalog();
    return {
      enabled: this.enabled, plan: o.plan && { id: o.plan.id, name: o.plan.name, monthlyPriceCents: o.plan.monthlyPriceCents },
      status: o.billingStatus, currentPeriodEnd: o.currentPeriodEnd, cancelAtPeriodEnd: o.cancelAtPeriodEnd,
      hasCustomer: !!o.stripeCustomerId, plans: this.enabled ? await this.plans() : [],
      paidProjects: ent.paidProjects, modules: ent.modules, currency: o.billingCurrency ?? cat.defaultCurrency,
      // A decrease is effective at the period end: what the organization will have then (null = no change scheduled).
      pendingChange: pending && o.retainedUntil ? { paidProjects: pending.paidProjects, modules: pending.modules, effectiveAt: o.retainedUntil } : null,
      period: usagePeriod(), usage, limits: pickLimits(await this.entitlements.limitsFor(o)),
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

  /** Validates an order against the catalog: known modules, a currency the catalog offers, a price for every line in that currency. */
  private async resolveOrder(input: OrderInput, fallbackCurrency?: string | null) {
    const modules = [...new Set(input.modules ?? [])];
    for (const m of modules) if (!isModuleKey(m)) throw new BadRequestException(`Unknown module "${m}"`);
    const paidProjects = input.paidProjects ?? 0;
    const cat = await this.catalog();
    const currency = (input.currency ?? fallbackCurrency ?? cat.defaultCurrency).toLowerCase();
    if (!cat.currencies.includes(currency)) throw new BadRequestException(`Currency "${currency}" is not offered (available: ${cat.currencies.join(', ') || 'none'})`);
    const rows = await this.prisma.billingPrice.findMany({ where: { active: true, currency, unitAmount: { not: null }, product: { active: true } }, orderBy: { createdAt: 'asc' } });
    const priceOf = (product: string) => rows.filter((r) => r.productKey === product).at(-1)?.stripePriceId;
    const lines = new Map<string, number>(); // product → quantity
    const prices = new Map<string, string>(); // product → Stripe price id
    const want: [string, number][] = [...(paidProjects > 0 ? [[PROJECT_PRODUCT, paidProjects] as [string, number]] : []), ...modules.map((m) => [m, 1] as [string, number])];
    for (const [product, qty] of want) {
      const price = priceOf(product);
      if (!price) throw new BadRequestException(`"${product}" has no price in ${currency}`);
      lines.set(product, qty); prices.set(product, price);
    }
    return { currency, paidProjects, modules: modules as BillingModuleKey[], lines, prices };
  }

  async checkout(orgId: string, order: OrderInput, userId: string) {
    const cfg = this.cfg();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
    const o = await this.resolveOrder(order);
    if (!o.lines.size) throw new BadRequestException('Nothing to subscribe to: choose at least one paid project or one module');
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    // A second Checkout would create a second, parallel subscription: changes go through PATCH /billing/subscription.
    if (org.stripeSubscriptionId && PAID.has(org.billingStatus)) throw new ConflictException('A subscription is already active: change it from the billing page');
    // `incomplete` = a Checkout still being paid (3-D Secure): a second session would end with two subscriptions billing the same customer.
    // Someone who abandoned the 3-D Secure step cannot start over until Stripe expires it (`incomplete_expired`, within 24 hours): say so.
    if (org.stripeSubscriptionId && org.billingStatus === 'incomplete') {
      throw new ConflictException('A subscription payment is still pending (an unfinished card confirmation, for example): complete or cancel it from the billing portal. If you abandoned it, it expires on its own within 24 hours and you can then subscribe again');
    }
    if (org.billingCurrency && org.billingCurrency !== o.currency) throw new ConflictException(`This organization is billed in ${org.billingCurrency}: Stripe does not allow another currency on the same customer`);
    const customer = await this.customerFor(orgId, user.email);
    const back = `${config.publicUrl}/organization`;
    const s = await stripeRequest<{ url: string }>(cfg, 'POST', 'checkout/sessions', {
      mode: 'subscription', customer, client_reference_id: orgId,
      line_items: [...o.lines].map(([product, quantity]) => ({ price: o.prices.get(product), quantity })),
      subscription_data: { metadata: { org_id: orgId } }, allow_promotion_codes: true,
      success_url: `${back}?billing=success`, cancel_url: `${back}?billing=cancel`,
    });
    await this.audit.log(orgId, `user:${user.id}`, 'billing.checkout', orgId, { currency: o.currency, paidProjects: o.paidProjects, modules: o.modules });
    return { url: s.url };
  }

  /** Legacy: subscribes to a whole plan (one Stripe price per plan). */
  async checkoutPlan(orgId: string, planId: string, userId: string) {
    const cfg = this.cfg();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
    const plan = await this.prisma.plan.findUnique({ where: { id: planId } });
    if (!plan?.stripePriceId) throw new NotFoundException('Plan not offered for self-serve subscription');
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (org.stripeSubscriptionId && PAID.has(org.billingStatus)) throw new ConflictException('A subscription is already active: change it from the billing portal');
    if (org.stripeSubscriptionId && org.billingStatus === 'incomplete') {
      throw new ConflictException('A subscription payment is still pending (an unfinished card confirmation, for example): complete or cancel it from the billing portal. If you abandoned it, it expires on its own within 24 hours and you can then subscribe again');
    }
    const customer = await this.customerFor(orgId, user.email);
    const back = `${config.publicUrl}/organization`;
    const s = await stripeRequest<{ url: string }>(cfg, 'POST', 'checkout/sessions', {
      mode: 'subscription', customer, client_reference_id: orgId, line_items: [{ price: plan.stripePriceId, quantity: 1 }],
      subscription_data: { metadata: { org_id: orgId } }, allow_promotion_codes: true,
      success_url: `${back}?billing=success`, cancel_url: `${back}?billing=cancel`,
    });
    await this.audit.log(orgId, `user:${user.id}`, 'billing.checkout', plan.id, { plan: plan.name });
    return { url: s.url };
  }

  /**
   * PATCH /billing/subscription: sets the paid projects and modules of the live subscription.
   * Additions and increases are invoiced at once (prorated); decreases and removals apply to the next invoice with no credit
   * (`proration_behavior: none`) and the organization keeps what it paid for until the period end (see `entitlementsOf`).
   * An empty order cancels at the period end. Serialized per organization, like the webhook.
   */
  async updateSubscription(orgId: string, order: OrderInput, userId: string) {
    const cfg = this.cfg();
    const org0 = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org0.stripeSubscriptionId || !PAID.has(org0.billingStatus)) throw new ConflictException('No active subscription: subscribe first');
    if (order.currency && org0.billingCurrency && order.currency.toLowerCase() !== org0.billingCurrency) {
      throw new ConflictException(`This subscription is billed in ${org0.billingCurrency}: the currency cannot change`);
    }
    const o = await this.resolveOrder(order, org0.billingCurrency);
    if (org0.billingCurrency && org0.billingCurrency !== o.currency) throw new ConflictException(`This subscription is billed in ${org0.billingCurrency}: the currency cannot change`);
    const subId = org0.stripeSubscriptionId;
    const done = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(orgId)}))`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      if (org.stripeSubscriptionId !== subId || !PAID.has(org.billingStatus)) throw new ConflictException('The subscription changed meanwhile: reload and try again');
      const sub = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(subId)}`).catch(rethrowStripe);
      const known = new Map((await tx.billingPrice.findMany()).map((p) => [p.stripePriceId, p.productKey]));
      const current = new Map<string, StripeItem>(); // product → item
      for (const it of sub.items.data) {
        const product = known.get(it.price.id);
        if (!product) {
          if (await tx.plan.findUnique({ where: { stripePriceId: it.price.id }, select: { id: true } })) throw new ConflictException('This subscription is a legacy plan: change it from the billing portal');
          continue; // unknown line: left untouched
        }
        if (!current.has(product)) current.set(product, it);
      }
      const grow: Record<string, unknown>[] = [], shrink: Record<string, unknown>[] = [];
      const cancel = o.lines.size === 0; // nothing left to sell: the subscription ends with the period, its lines stay (a subscription cannot be empty)
      for (const [product, item] of cancel ? [] : current) {
        const qty = o.lines.get(product);
        if (qty === undefined) { shrink.push({ id: item.id, deleted: true }); continue; }
        const price = o.prices.get(product)!, have = item.quantity ?? 1;
        if (qty > have) grow.push({ id: item.id, price, quantity: qty });
        else if (qty < have || price !== item.price.id) shrink.push({ id: item.id, price, quantity: qty });
      }
      for (const [product, qty] of o.lines) if (!current.has(product)) grow.push({ price: o.prices.get(product), quantity: qty });
      // Additions first, so the subscription is never empty between the two calls.
      if (grow.length) await stripeRequest(cfg, 'POST', `subscriptions/${encodeURIComponent(subId)}`, { items: grow, proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete' }).catch(rethrowStripe);
      if (shrink.length || cancel !== sub.cancel_at_period_end) {
        await stripeRequest(cfg, 'POST', `subscriptions/${encodeURIComponent(subId)}`, { ...(shrink.length ? { items: shrink } : {}), proration_behavior: 'none', cancel_at_period_end: cancel }).catch(rethrowStripe);
      }
      return this.apply(tx, cfg, org.id, subId);
    }, { maxWait: 10_000, timeout: 60_000 });
    if (done?.changed) await this.audit.log(orgId, 'system:stripe', 'billing.subscription.sync', done.subId, done.meta);
    if (done) await this.audit.log(orgId, `user:${userId}`, 'billing.subscription.update', subId, { currency: o.currency, paidProjects: o.paidProjects, modules: o.modules });
    return { url: `${config.publicUrl}/organization?billing=updated` };
  }

  async portal(orgId: string) {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org.stripeCustomerId) throw new NotFoundException('No billing account yet: subscribe first');
    const s = await stripeRequest<{ url: string }>(cfg, 'POST', 'billing_portal/sessions', { customer: org.stripeCustomerId, return_url: `${config.publicUrl}/organization` });
    return { url: s.url };
  }

  /** Organization deletion: ends the subscription at once so nothing is charged after the data is gone. No-op without billing. */
  async cancelSubscription(orgId: string) {
    if (!this.enabled) return;
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { stripeSubscriptionId: true, billingStatus: true } });
    if (!org?.stripeSubscriptionId || ['canceled', 'incomplete_expired'].includes(org.billingStatus)) return; // terminal: nothing to cancel
    await stripeRequest(config.stripe!, 'DELETE', `subscriptions/${encodeURIComponent(org.stripeSubscriptionId)}`).catch((e: unknown) => {
      if (!(e instanceof StripeError && e.status === 404)) throw e; // already gone at Stripe
    });
    await this.audit.log(orgId, 'system:stripe', 'billing.subscription.cancel', org.stripeSubscriptionId, { reason: 'organization.deletion' });
  }

  // ---- webhook ----

  /** Verified webhook event. Always re-reads the subscription from Stripe, so out-of-order or replayed events converge. */
  async handle(event: StripeEvent) {
    const o = event.data.object;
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
    if (!found) return void this.log.warn(`subscription ${probe.id}: no organization for customer ${probe.customer}`);
    const applied = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey(found.id)}))`;
      return this.apply(tx, cfg, found.id, subscriptionId);
    }, { maxWait: 10_000, timeout: 30_000 });
    if (applied?.changed) await this.audit.log(applied.orgId, 'system:stripe', 'billing.subscription.sync', applied.subId, applied.meta);
  }

  /** Writes the subscription state on the organization. The caller holds the organization's billing lock. */
  private async apply(tx: Prisma.TransactionClient, cfg: NonNullable<typeof config.stripe>, orgId: string, subscriptionId: string) {
    const sub = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(subscriptionId)}`);
    const org = await tx.organization.findUnique({ where: { id: orgId } });
    if (!org || sub.customer !== org.stripeCustomerId) return void this.log.warn(`subscription ${sub.id}: customer ${sub.customer} no longer matches organization ${orgId}`);
    // An older subscription of the same customer must not overwrite the current one.
    if (org.stripeSubscriptionId && org.stripeSubscriptionId !== sub.id && PAID.has(org.billingStatus) && !PAID.has(sub.status)) return;
    const paid = PAID.has(sub.status);
    // Every line is classified: project price → paid projects, module price → module, legacy plan price → that plan, anything else grants nothing.
    const known = new Map((await tx.billingPrice.findMany()).map((p) => [p.stripePriceId, p.productKey]));
    let projects = 0, legacy: { id: string } | null = null;
    const modules = new Set<BillingModuleKey>();
    for (const it of sub.items.data) {
      const product = known.get(it.price.id);
      if (product === PROJECT_PRODUCT) projects += Math.max(0, it.quantity ?? 1);
      else if (product && isModuleKey(product)) { if ((it.quantity ?? 1) > 0) modules.add(product); }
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
    const nextProjects = paid ? projects : 0;
    const nextModules = paid ? BILLING_MODULE_KEYS.filter((k) => modules.has(k)) : [];
    // Decrease (fewer projects, a module removed) while paid: effective at the period end, the organization keeps what it paid for until then.
    const before = entitlementsOf(org);
    const decrease = paid && !!periodEndAt && periodEndAt.getTime() > Date.now() && (before.paidProjects > nextProjects || before.modules.some((m) => !nextModules.includes(m)));
    await tx.organization.update({
      where: { id: org.id },
      data: {
        planId, stripeSubscriptionId: sub.id, billingStatus: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, currentPeriodEnd: periodEndAt,
        paidProjects: nextProjects, billingModules: nextModules, billingCurrency: sub.currency?.toLowerCase() ?? org.billingCurrency,
        retainedPaidProjects: decrease ? before.paidProjects : 0, retainedModules: decrease ? before.modules : [], retainedUntil: decrease ? periodEndAt : null,
      },
    });
    const changed = planId !== org.planId || sub.status !== org.billingStatus || nextProjects !== org.paidProjects || nextModules.join() !== org.billingModules.join();
    // Audited by the caller once the transaction (and its lock on the organization row) is over.
    return { orgId: org.id, subId: sub.id, changed, meta: { status: sub.status, planId, paidProjects: nextProjects, modules: nextModules } };
  }
}

/** Stripe errors from a user-triggered change: a refused card is a 402, anything else a 502 (not our bug, not the user's). */
function rethrowStripe(e: unknown): never {
  if (e instanceof StripeError) {
    if (e.status === 404) throw new NotFoundException('Subscription not found at Stripe');
    if (e.status === 402) throw new HttpException(`Payment failed: ${e.message}`, 402);
    throw new BadGatewayException(`Stripe refused the change: ${e.message}`);
  }
  throw e;
}
