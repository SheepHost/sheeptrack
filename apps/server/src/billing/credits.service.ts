import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { runLocked } from '../core/lock.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { UsageService, usagePeriod } from '../core/usage.service.js';
import { RefusedException } from '../core/refused.exception.js';
import {
  ALERT_RANK, CREDIT_METRIC, creditAlertState, creditsAvailable, creditsUsable, ledgerActor, pointsFor, unitsIn, unpaidSessionStatus, UNIT, type CreditPack,
} from './credits.js';
import { billingLockKey, EntitlementsService } from './entitlements.service.js';
import { creditMail, mailLocale, QUOTA_METRICS } from './mail-text.js';
import { checkoutTax, StripeError, stripeRequest } from './stripe.js';

interface StripeCheckoutSession {
  id: string; mode?: string; status?: string; payment_status?: string; customer?: string | null; payment_intent?: string | { id: string } | null;
  metadata?: Record<string, string> | null; amount_subtotal?: number | null; currency?: string | null;
  total_details?: { amount_discount?: number | null } | null;
}
interface StripeCharge { id: string; payment_intent?: string | { id: string } | null; customer?: string | null; amount: number; amount_refunded: number }
interface StripeDispute { id: string; charge: string | { id: string }; amount: number; status: string }

/**
 * Dispute statuses for which the money has left the seller's balance: an open dispute (`needs_response`, `under_review`) or a lost one.
 * Inquiries (`warning_*`) withdraw nothing; a won dispute gives the money back.
 */
const WITHDRAWN = new Set(['needs_response', 'under_review', 'lost']);

const LEDGER_PAGE = 50;
const ORG_FIELDS = {
  id: true, name: true, deletionRequestedAt: true, stripeCustomerId: true, billingCurrency: true, creditsEnabled: true, creditBalance: true, creditAlert: true,
  billingStatus: true, billingPlan: true, billingSeats: true, retainedPlan: true, retainedSeats: true, retainedUntil: true,
} as const;
type AlertOrg = Prisma.OrganizationGetPayload<{ select: typeof ORG_FIELDS }>;
type AlertState = 'low' | 'zero';

/** 402 for the free tier, Starter or a lapsed subscription: credits come with Premium and Enterprise. */
export class PaidPlanRequiredException extends HttpException {
  constructor() {
    super({ statusCode: 402, error: 'paid_plan_required', message: 'Credits are available on the Premium and Enterprise plans: choose one of them first' }, 402);
  }
}

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id ?? null);
/**
 * Extra usage paid with credit points (hosted offer only).
 *
 *  - The owner switches credits on (Premium or Enterprise). Then, once a monthly quota is reached and while the balance is positive,
 *    ingestion goes on, and what it accepts beyond the quota is counted in memory (`credit_*` metrics of org_usage, flushed every 10 s
 *    like the other counters): nothing is written per event.
 *  - Every minute (one instance), `settle` turns those counters into points: whole rate units only, the part of a unit not complete yet
 *    waits for the next run. One transaction per organization, under its billing lock: a ledger row, the new balance and the units
 *    already charged move together. The balance may go below 0 by the usage of the last run; ingestion then stops when its 30 s project cache renews (about 100 s
 *    after the balance reached 0 in the worst case: flush, then this task, then the cache).
 *  - Packs are bought with Stripe Checkout (payment mode, `price_data` from the operator's settings, a snapshot of points and amount in
 *    `credit_purchases`). The points are added only when Stripe says the session is paid, read back from Stripe, once per purchase.
 *    A refund takes back the points pro rata of the refunded amount.
 */
@Injectable()
export class CreditsService {
  private readonly log = new Logger('Credits');

  constructor(
    private readonly prisma: PrismaService, private readonly usage: UsageService, private readonly entitlements: EntitlementsService,
    private readonly mailer: MailerService, private readonly audit: AuditService,
  ) {}

  private cfg() {
    if (!this.entitlements.hosted) throw new ServiceUnavailableException('Billing is not enabled on this instance');
    return config.stripe!;
  }

  // ---- organization view ----

  /** Credits part of GET /organizations/:id/billing. */
  async view(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: ORG_FIELDS });
    const s = await this.entitlements.settings();
    const period = usagePeriod();
    const [charges, last] = await this.prisma.withOrg(orgId, (tx) => Promise.all([
      tx.creditCharge.findMany({ where: { organizationId: orgId, period } }),
      tx.creditPurchase.findFirst({ where: { organizationId: orgId, status: 'paid' }, orderBy: { paidAt: 'desc' }, select: { points: true } }),
    ]));
    // Three independent counters (read-only, each behind its own key in UsageService): read together, keys in QUOTA_METRICS order.
    const counts = await Promise.all(QUOTA_METRICS.map((m) => this.usage.current(orgId, CREDIT_METRIC[m])));
    const extra: Record<string, number> = Object.fromEntries(QUOTA_METRICS.map((m, i) => [m, counts[i]]));
    // Never billed yet: the packs show their price in the default currency (the purchase itself still needs the currency of the subscription).
    const currency = org.billingCurrency ?? s.defaultCurrency;
    return {
      enabled: org.creditsEnabled,
      balance: Number(org.creditBalance),
      /** The plan allows credits (paid Premium or Enterprise). */
      available: this.entitlements.hosted && creditsAvailable(org),
      /** Extra usage is accepted right now. */
      usable: this.entitlements.hosted && creditsUsable(org),
      currency,
      packs: s.creditPacks.map((p) => ({ id: p.id, points: p.points, amount: currency ? p.prices[currency] ?? null : null })),
      rates: s.creditRates,
      lastPackPoints: last ? Number(last.points) : null,
      /** This month: usage accepted beyond the quotas, and the points already debited for it. */
      period, extra, pointsThisPeriod: charges.reduce((n, c) => n + Number(c.points), 0),
    };
  }

  /** History, newest first, LEDGER_PAGE rows a page; `cursor` is the id of the last row of the previous page. */
  async ledger(orgId: string, cursor?: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const after = cursor ? await tx.creditLedger.findFirst({ where: { id: cursor, organizationId: orgId }, select: { createdAt: true, id: true } }) : null;
      if (cursor && !after) throw new BadRequestException('Unknown cursor');
      const rows = await tx.creditLedger.findMany({
        where: { organizationId: orgId, ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LEDGER_PAGE + 1,
      });
      const items = rows.slice(0, LEDGER_PAGE).map((r) => ({
        id: r.id, kind: r.kind, points: Number(r.points), balanceAfter: Number(r.balanceAfter), period: r.period, details: r.details, createdAt: r.createdAt,
        actor: ledgerActor(r.actor),
      }));
      return { items, nextCursor: rows.length > LEDGER_PAGE ? items.at(-1)!.id : null };
    });
  }

  /** The owner switches extra usage on or off. On needs a paid plan; off is always allowed (it never loses points). */
  async setEnabled(orgId: string, enabled: boolean, userId: string) {
    this.cfg();
    const changed = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(orgId)}))`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId }, select: ORG_FIELDS });
      if (enabled && !creditsAvailable(org)) throw new PaidPlanRequiredException();
      if (org.creditsEnabled === enabled) return false;
      await tx.organization.update({ where: { id: orgId }, data: { creditsEnabled: enabled } });
      return true;
    });
    if (changed) await this.audit.log(orgId, `user:${userId}`, enabled ? 'billing.credits.enable' : 'billing.credits.disable', orgId, {});
    return this.view(orgId);
  }

  // ---- purchase ----

  /** Stripe Checkout (payment mode) for one pack, in the currency of the organization's subscription. Points are added by the webhook. */
  async checkout(orgId: string, packId: string, userId: string) {
    const cfg = this.cfg();
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: ORG_FIELDS });
    if (org.deletionRequestedAt) throw new RefusedException(409, 'deletion_scheduled', 'This organization is scheduled for deletion');
    if (!creditsAvailable(org)) throw new PaidPlanRequiredException();
    const s = await this.entitlements.settings();
    const pack: CreditPack | undefined = s.creditPacks.find((p) => p.id === packId);
    if (!pack) throw new BadRequestException(`Unknown credit pack "${packId}"`);
    const currency = org.billingCurrency;
    const amount = currency ? pack.prices[currency] : undefined;
    if (!currency || !amount) throw new BadRequestException(`This pack has no price in ${currency ?? 'the currency of your subscription'}`);
    if (!org.stripeCustomerId) throw new ConflictException('No billing account yet: subscribe first');
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true } });
    // The snapshot the webhook will credit: written first, so a session can never exist without it.
    const purchase = await this.prisma.withOrg(orgId, (tx) => tx.creditPurchase.create({
      data: { organizationId: orgId, packId: pack.id, points: pack.points, amount, currency, createdBy: user.id },
    }));
    const back = `${config.publicUrl}/organization?tab=plan`;
    const metadata = { kind: 'credits', org_id: orgId, purchase_id: purchase.id };
    let session: { id: string; url: string };
    try {
      session = await stripeRequest<{ id: string; url: string }>(cfg, 'POST', 'checkout/sessions', {
        mode: 'payment', customer: org.stripeCustomerId, client_reference_id: orgId,
        line_items: [{
          quantity: 1,
          price_data: {
            currency, unit_amount: amount, product_data: { name: `SheepTrack credits: ${pack.points} points` },
            ...(s.taxEnabled ? { tax_behavior: s.creditTaxBehavior } : {}),
          },
        }],
        metadata, payment_intent_data: { metadata },
        success_url: `${back}&credits=success`, cancel_url: `${back}&credits=cancel`, ...checkoutTax(s.taxEnabled),
      }, `credits-${purchase.id}`);
    } catch (e) {
      await this.prisma.withOrg(orgId, (tx) => tx.creditPurchase.update({ where: { id: purchase.id }, data: { status: 'failed' } }));
      if (e instanceof StripeError) {
        this.log.error(`Stripe refused the credit Checkout session: ${e.message} (check the Stripe account setup, and Stripe Tax if it is switched on)`);
        throw new HttpException('The payment page could not be created. Please try again later or contact the instance operator.', 502);
      }
      throw e;
    }
    await this.prisma.withOrg(orgId, (tx) => tx.creditPurchase.update({ where: { id: purchase.id }, data: { stripeSessionId: session.id, status: 'open' } }));
    await this.audit.log(orgId, `user:${user.id}`, 'billing.credits.checkout', purchase.id, { pack: pack.id, points: pack.points, amount, currency });
    return { url: session.url };
  }

  // ---- webhook ----

  /**
   * A Checkout session event. Re-read from Stripe (an event body is never trusted for money), then, under the organization's billing
   * lock: paid → the points of the purchase snapshot, once; expired → closed; async payment failed → failed. Replays, duplicates and
   * events out of order converge on the same state. Returns false when the session is not a credit pack of this instance.
   */
  async syncSession(sessionId: string): Promise<boolean> {
    const cfg = this.cfg();
    const s = await stripeRequest<StripeCheckoutSession>(cfg, 'GET', `checkout/sessions/${encodeURIComponent(sessionId)}`);
    const md = s.metadata ?? {};
    if (md.kind !== 'credits' || !md.org_id || !md.purchase_id) return false;
    const org = await this.prisma.organization.findUnique({ where: { id: md.org_id }, select: { id: true, stripeCustomerId: true } });
    if (!org || !s.customer || org.stripeCustomerId !== s.customer) {
      this.log.warn(`credit session ${s.id}: customer ${s.customer} does not match organization ${md.org_id}, ignored`);
      return false;
    }
    const credited = await this.prisma.withOrg(org.id, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(org.id)}))`;
      const p = await tx.creditPurchase.findFirst({ where: { id: md.purchase_id, organizationId: org.id } });
      if (!p || (p.stripeSessionId && p.stripeSessionId !== s.id)) { this.log.warn(`credit session ${s.id}: no matching purchase ${md.purchase_id}`); return null; }
      // Settled for good: paid (credited once), mismatch (never credited), failed (a bank debit that did not go through: a later
      // `completed`/`unpaid` event must not show it as open again).
      if (p.status === 'paid' || p.status === 'mismatch' || (p.status === 'failed' && s.payment_status !== 'paid')) return null;
      const pi = idOf(s.payment_intent);
      if (s.payment_status === 'paid') {
        // The server is the authority on the price: a session that does not charge the snapshot's amount and currency credits nothing.
        // A discount (a customer coupon applied by Stripe) would pay less for the same points: refused the same way.
        const discount = s.total_details?.amount_discount ?? 0;
        if (s.amount_subtotal !== p.amount || (s.currency ?? '').toLowerCase() !== p.currency || discount > 0) {
          this.log.error(`credit session ${s.id}: paid ${s.amount_subtotal} ${s.currency} (discount ${discount}), expected ${p.amount} ${p.currency}: no points credited`);
          await tx.creditPurchase.update({ where: { id: p.id }, data: { status: 'mismatch', stripeSessionId: s.id, paymentIntent: pi } });
          return null;
        }
        await tx.creditPurchase.update({ where: { id: p.id }, data: { status: 'paid', stripeSessionId: s.id, paymentIntent: pi, paidAt: new Date() } });
        const balance = await this.move(tx, org.id, Number(p.points), { kind: 'purchase', purchaseId: p.id, actor: 'system:stripe', details: { pack: p.packId, amount: p.amount, currency: p.currency } });
        return { purchase: p.id, points: Number(p.points), balance };
      }
      const status = unpaidSessionStatus(s, p.status);
      // checkout.session.async_payment_failed leaves the session `complete` and `unpaid`: the caller says so.
      if (status !== p.status || (!p.stripeSessionId) || (pi && !p.paymentIntent)) {
        await tx.creditPurchase.update({ where: { id: p.id }, data: { status: status === 'creating' ? 'open' : status, stripeSessionId: s.id, paymentIntent: p.paymentIntent ?? pi } });
      }
      return null;
    });
    if (credited) await this.audit.log(org.id, 'system:stripe', 'billing.credits.purchase', credited.purchase, { points: credited.points, balance: credited.balance });
    return true;
  }

  /** checkout.session.async_payment_failed: the delayed payment (bank debit) did not go through. */
  async failSession(sessionId: string) {
    const cfg = this.cfg();
    const s = await stripeRequest<StripeCheckoutSession>(cfg, 'GET', `checkout/sessions/${encodeURIComponent(sessionId)}`);
    const md = s.metadata ?? {};
    if (md.kind !== 'credits' || !md.org_id || !md.purchase_id || s.payment_status === 'paid') return this.syncSession(sessionId);
    const org = await this.prisma.organization.findUnique({ where: { id: md.org_id }, select: { id: true, stripeCustomerId: true } });
    if (!org || org.stripeCustomerId !== s.customer) return false;
    await this.prisma.withOrg(org.id, (tx) => tx.creditPurchase.updateMany({ where: { id: md.purchase_id, organizationId: org.id, status: { in: ['creating', 'open'] } }, data: { status: 'failed', stripeSessionId: s.id } }));
    return true;
  }

  /** A dispute event: the charge it is about is settled again (the dispute is read back from Stripe through the charge). */
  async syncDispute(disputeId: string) {
    const cfg = this.cfg();
    const d = await stripeRequest<StripeDispute>(cfg, 'GET', `disputes/${encodeURIComponent(disputeId)}`);
    const charge = typeof d.charge === 'string' ? d.charge : d.charge?.id;
    if (charge) await this.syncCharge(charge);
  }

  /**
   * charge.refunded and dispute events: the points of a pack follow the money the seller still holds for it. Points taken back =
   * points x (refunded + disputed) / charged, where `amount_refunded` is cumulative and disputed counts the open and lost disputes, so
   * replays, partial refunds, a refund that fails later and a dispute won converge (points given back then). A refund that arrives before
   * the payment was credited credits it first. Charges of subscription invoices are ignored. The balance may go below 0, which stops
   * extra usage.
   */
  async syncCharge(chargeId: string) {
    const cfg = this.cfg();
    const ch = await stripeRequest<StripeCharge>(cfg, 'GET', `charges/${encodeURIComponent(chargeId)}`);
    const pi = idOf(ch.payment_intent);
    if (!pi || !ch.customer) return;
    const org = await this.prisma.organization.findUnique({ where: { stripeCustomerId: ch.customer }, select: { id: true } });
    if (!org) return;
    const find = () => this.prisma.withOrg(org.id, (tx) => tx.creditPurchase.findUnique({ where: { paymentIntent: pi } }));
    let p = await find();
    if (p?.status !== 'paid') {
      // Out of order (the refund webhook first): find the Checkout session of this payment and settle it.
      const list = await stripeRequest<{ data: StripeCheckoutSession[] }>(cfg, 'GET', 'checkout/sessions', { payment_intent: pi, limit: 1 });
      const s = list.data[0];
      if (s?.metadata?.kind !== 'credits') return; // a subscription invoice, or another product (or no session)
      await this.syncSession(s.id);
      p = await find();
      if (p?.status !== 'paid') { this.log.warn(`refund of ${pi}: the credit purchase is not paid, nothing taken back`); return; }
    }
    const purchase = p;
    const done = await this.prisma.withOrg(org.id, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(org.id)}))`;
      // Read under the lock: two events close together (two partial refunds, a retry racing a newer event) must not apply an older
      // state last, now that a lower target gives points back.
      const now = await stripeRequest<StripeCharge>(cfg, 'GET', `charges/${encodeURIComponent(chargeId)}`);
      const disputes = await stripeRequest<{ data: StripeDispute[] }>(cfg, 'GET', 'disputes', { charge: now.id, limit: 100 });
      const disputed = disputes.data.filter((d) => WITHDRAWN.has(d.status)).reduce((n, d) => n + d.amount, 0);
      const taken = Math.min(now.amount, Math.max(0, now.amount_refunded) + disputed);
      const ch = now;
      const cur = await tx.creditPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
      const points = Number(cur.points);
      const target = ch.amount > 0 ? Math.min(points, Math.floor((points * taken) / ch.amount)) : 0;
      const delta = target - Number(cur.refundedPoints);
      if (delta === 0) return null; // nothing new (a replayed event)
      await tx.creditPurchase.update({ where: { id: cur.id }, data: { refundedPoints: target } });
      // delta < 0: a refund that failed, or a dispute won: the points come back.
      const balance = await this.move(tx, org.id, -delta, { kind: 'refund', purchaseId: cur.id, actor: 'system:stripe', details: { charge: ch.id, refunded: ch.amount_refunded, disputed, amount: ch.amount } });
      return { delta, balance };
    }, { timeout: 45_000 });
    if (done) await this.audit.log(org.id, 'system:stripe', 'billing.credits.refund', purchase.id, { points: -done.delta, balance: done.balance });
  }

  // ---- operator ----

  /** An operator adds or removes points by hand (a goodwill gesture, a correction), with a reason kept in the ledger. */
  async grant(orgId: string, points: number, reason: string, operatorId: string) {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true } });
    if (!org) throw new NotFoundException();
    const balance = await this.prisma.withOrg(orgId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(orgId)}))`;
      return this.move(tx, orgId, points, { kind: 'grant', actor: `operator:${operatorId}`, details: { reason } });
    });
    await this.audit.log(orgId, `operator:${operatorId}`, 'billing.credits.grant', orgId, { points, reason, balance });
    return { balance };
  }

  // ---- usage ----

  @Interval(60_000)
  tick() {
    if (!this.entitlements.hosted) return;
    return runLocked(this.log, 'credits', async () => { await this.run(); });
  }

  /** One pass: convert extra usage (this month and the last, for the minutes around a month change), then the balance e-mails. */
  async run(now = new Date()) {
    await this.usage.flush();
    const periods = [usagePeriod(now), usagePeriod(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)))];
    // Sequential on purpose: last month is settled after this one, and each organization in turn under its billing lock, so a run never
    // holds more than one lock or one connection, and never competes with itself for an organization.
    for (const period of periods) {
      const rows = await this.prisma.$queryRaw<{ organization_id: string; metric: string; value: bigint }[]>`SELECT * FROM operator_usage(${period})`;
      const orgs = new Set(rows.filter((r) => r.metric.startsWith('credit_') && Number(r.value) > 0).map((r) => r.organization_id));
      for (const orgId of orgs) {
        try { await this.settle(orgId, period); } catch (e) { this.log.error(`credits of organization ${orgId} for ${period} not settled: ${(e as Error).message}`); }
      }
    }
    await this.alerts();
  }

  /**
   * Debits the extra usage of one organization and month not charged yet: whole rate units of each quota since the last run, at the
   * rates of now. One transaction under the billing lock: ledger row, balance and units charged together (a crash leaves all or nothing).
   */
  async settle(orgId: string, period: string): Promise<{ points: number; balance: number } | null> {
    const rates = (await this.entitlements.settings()).creditRates;
    if (!rates) { this.log.error('credit rates are not valid: extra usage is not debited until the operator fixes them'); return null; }
    const res = await this.prisma.withOrg(orgId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(orgId)}))`;
      const used = await tx.orgUsage.findMany({ where: { organizationId: orgId, period, metric: { in: Object.values(CREDIT_METRIC) } } });
      const charged = await tx.creditCharge.findMany({ where: { organizationId: orgId, period } });
      const details: Record<string, { units: number; points: number; amount: number }> = {};
      let total = 0;
      // Inside one interactive transaction (one connection): its statements run one after the other.
      for (const m of QUOTA_METRICS) {
        const amount = Number(used.find((u) => u.metric === CREDIT_METRIC[m])?.value ?? 0);
        const done = Number(charged.find((c) => c.metric === m)?.units ?? 0);
        const units = unitsIn(m, amount) - done;
        if (units <= 0) continue;
        const points = pointsFor(rates, m, units);
        details[m] = { units, points, amount: units * UNIT[m] };
        total += points;
        await tx.creditCharge.upsert({
          where: { organizationId_period_metric: { organizationId: orgId, period, metric: m } },
          create: { organizationId: orgId, period, metric: m, units, points },
          update: { units: { increment: units }, points: { increment: points } },
        });
      }
      if (!Object.keys(details).length) return null;
      const balance = await this.move(tx, orgId, -total, { kind: 'usage', period, actor: 'system:credits', details });
      return { points: total, balance };
    });
    return res;
  }

  /**
   * Balance e-mails to owners and admins, from the state of each organization with credits on: `low` (under 20 % of the last pack
   * bought), then `zero`. `credit_alert` records the last one sent, only once a mail went out (a failure is tried again next run); a
   * balance back above the threshold (a purchase, a grant) clears it, so the next drop warns again.
   */
  async alerts(): Promise<{ orgId: string; state: AlertState }[]> {
    const orgs = await this.prisma.organization.findMany({ where: { OR: [{ creditsEnabled: true }, { creditAlert: { not: null } }], deletionRequestedAt: null }, select: ORG_FIELDS });
    const sent: { orgId: string; state: AlertState }[] = [];
    // One organization after the other: each reads, mails, then records its own state; a failure stays with that organization.
    for (const org of orgs) {
      try {
        const state = await this.alertOrg(org);
        if (state) sent.push({ orgId: org.id, state });
      } catch (e) {
        this.log.warn(`credit alerts of organization ${org.id} failed: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  /** The balance e-mail of one organization. Returns the state mailed, or null when nothing went out. */
  private async alertOrg(org: AlertOrg): Promise<AlertState | null> {
    const state = await this.alertState(org);
    const prev = org.creditAlert === 'low' || org.creditAlert === 'zero' ? org.creditAlert : null;
    if (state === prev) return null;
    if (!state || (prev && ALERT_RANK[state] < ALERT_RANK[prev])) { // back above a threshold: re-arm, nothing to say
      await this.recordAlert(org, state);
      return null;
    }
    if (!(await this.mailAlert(org, state))) return null; // tried again at the next run
    await this.recordAlert(org, state);
    return state;
  }

  /**
   * The alert the balance calls for. Only for an organization that can use credits (switched on, paid plan) and has had some (a purchase
   * or a grant): switching credits on with an empty balance, or a lapsed subscription that cannot buy, gets no "used up" e-mail.
   */
  private async alertState(org: AlertOrg): Promise<AlertState | null> {
    const last = await this.prisma.withOrg(org.id, (tx) => tx.creditPurchase.findFirst({ where: { organizationId: org.id, status: 'paid' }, orderBy: { paidAt: 'desc' }, select: { points: true } }));
    const hadAny = !!last || !!(await this.prisma.withOrg(org.id, (tx) => tx.creditLedger.findFirst({ where: { organizationId: org.id }, select: { id: true } })));
    if (!org.creditsEnabled || !creditsAvailable(org) || !hadAny) return null;
    return creditAlertState(Number(org.creditBalance), last ? Number(last.points) : null);
  }

  /** Records the state, unless another run changed it in between (compare-and-set on the value read). */
  private async recordAlert(org: AlertOrg, state: AlertState | null) {
    await this.prisma.organization.updateMany({ where: { id: org.id, creditAlert: org.creditAlert }, data: { creditAlert: state } });
  }

  /** Mails the owners and admins. True when at least one got it, or when there is nobody to mail. */
  private async mailAlert(org: AlertOrg, state: AlertState): Promise<boolean> {
    const to = await this.prisma.withOrg(org.id, (tx) => tx.membership.findMany({
      where: { organizationId: org.id, role: { in: ['owner', 'admin'] } }, select: { user: { select: { email: true, language: true } } },
    }));
    let ok = 0;
    // One message after the other (as the quota alerts do): no burst on the SMTP relay.
    for (const m of to) {
      const mail = creditMail({ locale: mailLocale(m.user.language), org: org.name, state, balance: Number(org.creditBalance), url: `${config.publicUrl}/organization?tab=plan` });
      try { await this.mailer.send(m.user.email, mail.subject, mail.text); ok++; } catch (e) { this.log.warn(`credit alert to a member of ${org.id} not sent: ${(e as Error).message}`); }
    }
    return !to.length || ok > 0;
  }

  /** Adds `points` (negative to debit) to the balance and writes the ledger row. The caller holds the organization's billing lock. */
  private async move(tx: Tx, orgId: string, points: number, row: { kind: 'purchase' | 'usage' | 'refund' | 'grant'; actor: string; purchaseId?: string; period?: string; details?: object }): Promise<number> {
    const [org] = await tx.$queryRaw<{ credit_balance: bigint }[]>`
      UPDATE organizations SET credit_balance = credit_balance + ${points}::bigint WHERE id = ${orgId}::uuid RETURNING credit_balance`;
    if (!org) throw new NotFoundException('Organization not found');
    const balance = Number(org.credit_balance);
    await tx.creditLedger.create({
      data: { organizationId: orgId, kind: row.kind, points, balanceAfter: balance, purchaseId: row.purchaseId, period: row.period, details: row.details ?? {}, actor: row.actor },
    });
    return balance;
  }
}

export type { QuotaMetric } from './mail-text.js';
