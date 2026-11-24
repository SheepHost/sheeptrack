import { ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { defaultPlanId } from '../core/usage.service.js';
import { StripeError, stripeRequest } from './stripe.js';

/** Statuses during which the paid plan applies (past_due: Stripe is still retrying the card). */
export const PAID = new Set(['active', 'trialing', 'past_due']);

/** A subscription that will keep charging: paid status and not set to end at the period end. */
export const renewing = (o: { stripeSubscriptionId: string | null; billingStatus: string; cancelAtPeriodEnd: boolean }) =>
  !!o.stripeSubscriptionId && PAID.has(o.billingStatus) && !o.cancelAtPeriodEnd;

interface StripeSubscription {
  id: string; customer: string; status: string; cancel_at_period_end: boolean; metadata?: Record<string, string>;
  current_period_end?: number; // pre-basil API versions
  items: { data: { price: { id: string }; current_period_end?: number }[] };
}
interface StripeEvent { id: string; type: string; data: { object: { id: string; object: string; subscription?: string | null; client_reference_id?: string | null } } }

/** FR-ORG-14: Stripe Checkout for new subscriptions, Billing Portal for changes, webhook mirrors the subscription on the org. */
@Injectable()
export class BillingService {
  private readonly log = new Logger('Billing');
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  get enabled() { return !!config.stripe && config.tenancyMode === 'multi'; }

  private cfg() {
    if (!this.enabled) throw new ServiceUnavailableException('Billing is not enabled on this instance');
    return config.stripe!;
  }

  /** Self-serve plans: those with a Stripe price, cheapest first. */
  async plans() {
    const rows = await this.prisma.plan.findMany({ where: { stripePriceId: { not: null } }, orderBy: [{ monthlyPriceCents: 'asc' }, { name: 'asc' }] });
    return rows.map((p) => ({ id: p.id, name: p.name, monthlyPriceCents: p.monthlyPriceCents, limits: p.limits, features: p.features }));
  }

  async status(orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: { select: { id: true, name: true, monthlyPriceCents: true } } } });
    return {
      enabled: this.enabled, plan: o.plan, status: o.billingStatus, currentPeriodEnd: o.currentPeriodEnd, cancelAtPeriodEnd: o.cancelAtPeriodEnd,
      hasCustomer: !!o.stripeCustomerId, plans: this.enabled ? await this.plans() : [],
    };
  }

  private async customerFor(orgId: string, email: string): Promise<string> {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (org.stripeCustomerId) return org.stripeCustomerId;
    // Idempotency key: two concurrent checkouts get the same customer back from Stripe.
    const c = await stripeRequest<{ id: string }>(cfg, 'POST', 'customers', { name: org.name, email, metadata: { org_id: orgId } }, `customer-${orgId}`);
    await this.prisma.organization.updateMany({ where: { id: orgId, stripeCustomerId: null }, data: { stripeCustomerId: c.id } });
    return (await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).stripeCustomerId!;
  }

  async checkout(orgId: string, planId: string, userId: string) {
    const cfg = this.cfg();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
    const plan = await this.prisma.plan.findUnique({ where: { id: planId } });
    if (!plan?.stripePriceId) throw new NotFoundException('Plan not offered for self-serve subscription');
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    // A second Checkout would create a second, parallel subscription: plan changes go through the portal.
    if (org.stripeSubscriptionId && PAID.has(org.billingStatus)) throw new ConflictException('A subscription is already active: change it from the billing portal');
    // `incomplete` = a Checkout still being paid (3-D Secure): a second session would end with two subscriptions billing the same customer.
    // Someone who abandoned the 3-D Secure step cannot start over until Stripe expires it (`incomplete_expired`, within 24 hours): say so.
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

  async portal(orgId: string) {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    if (!org.stripeCustomerId) throw new NotFoundException('No billing account yet: subscribe to a plan first');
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
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.billing.${found.id}`}))`;
      const sub = await stripeRequest<StripeSubscription>(cfg, 'GET', `subscriptions/${encodeURIComponent(subscriptionId)}`);
      const org = await tx.organization.findUnique({ where: { id: found.id } });
      if (!org || sub.customer !== org.stripeCustomerId) return void this.log.warn(`subscription ${sub.id}: customer ${sub.customer} no longer matches organization ${found.id}`);
      // An older subscription of the same customer must not overwrite the current one.
      if (org.stripeSubscriptionId && org.stripeSubscriptionId !== sub.id && PAID.has(org.billingStatus) && !PAID.has(sub.status)) return;
      const item = sub.items.data[0];
      const plan = item && (await tx.plan.findUnique({ where: { stripePriceId: item.price.id } }));
      if (PAID.has(sub.status) && !plan) this.log.error(`subscription ${sub.id}: price ${item?.price.id} matches no plan; default plan applied`);
      // An unknown price must not keep the previous (possibly higher) plan.
      const planId = PAID.has(sub.status) && plan ? plan.id : await defaultPlanId(tx);
      const periodEnd = item?.current_period_end ?? sub.current_period_end;
      await tx.organization.update({
        where: { id: org.id },
        data: { planId, stripeSubscriptionId: sub.id, billingStatus: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null },
      });
      return { orgId: org.id, subId: sub.id, status: sub.status, planId, changed: planId !== org.planId || sub.status !== org.billingStatus };
    }, { maxWait: 10_000, timeout: 30_000 });
    if (applied?.changed) await this.audit.log(applied.orgId, 'system:stripe', 'billing.subscription.sync', applied.subId, { status: applied.status, planId: applied.planId });
  }
}
