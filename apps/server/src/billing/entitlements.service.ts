import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { config } from '../config.js';
import { storedPacks, storedRates, type CreditPack, type CreditRates } from './credits.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { limitsOf, type OrgLimits } from '../core/usage.service.js';
import {
  entitlementsOf, isModuleKey, mergeLimits, pickLimits, PLAN_PROJECTS, QUOTA_KEYS,
  type EntitlementFields, type Entitlements, type Limits,
} from './catalog.js';

export interface BillingSettingsView {
  defaultCurrency: string; free: Limits; starter: Limits; premium: Limits; enterprise: Limits; taxEnabled: boolean;
  /** Credit packs on sale and the points per unit of extra usage (null: no valid rates, nothing is debited and nothing sold). */
  creditPacks: CreditPack[]; creditRates: CreditRates | null; creditTaxBehavior: 'exclusive' | 'inclusive';
}

const SETTINGS_TTL_MS = 30_000;

/** Advisory lock shared by every write that depends on the paid seats (subscription changes, invitations, new members). */
export const billingLockKey = (orgId: string) => `sheeptrack.billing.${orgId}`;

/** 402 raised when a member would exceed the paid seats of an Enterprise subscription. */
export class SeatsExhaustedException extends HttpException {
  constructor(seats: number) {
    super({
      statusCode: 402, error: 'seats_exhausted', seats,
      message: `All ${seats} paid seats of this organization are taken (members and pending invitations): add seats from the billing page first`,
    }, HttpStatus.PAYMENT_REQUIRED);
  }
}

const FIELDS = { billingStatus: true, billingPlan: true, billingSeats: true, retainedPlan: true, retainedSeats: true, retainedUntil: true } as const;

/**
 * What an organization may do: quotas, number of projects, premium modules, seats.
 *  - self-hosted (TENANCY_MODE != multi): never any project, quota or seat limit;
 *  - multi without Stripe: only the limits of the assigned plan (as before);
 *  - multi with Stripe (the hosted offer): everything follows the plan of the subscription: free (1 project, free allowance,
 *    no module), Starter (5 projects, larger allowance, no module), Premium (unlimited projects, Premium allowance and modules),
 *    Enterprise (Premium + its own modules, per-seat, larger allowance). See catalog.ts for the exact lists.
 * Premium modules are decided by the ModuleGate (modules/gate.ts), which asks `hasModule` here only on the hosted offer;
 * outside it the instance licence decides.
 */
@Injectable()
export class EntitlementsService {
  private cached?: { at: number; value: BillingSettingsView };

  constructor(private readonly prisma: PrismaService) {}

  /** Hosted offer with self-serve billing. */
  get hosted() { return !!config.stripe && config.tenancyMode === 'multi'; }

  /** Allowances and default currency, read from billing_settings (30 s cache; operator changes call `invalidate`). */
  async settings(): Promise<BillingSettingsView> {
    if (this.cached && Date.now() - this.cached.at < SETTINGS_TTL_MS) return this.cached.value;
    const row = await this.prisma.billingSettings.findUnique({ where: { id: 'default' } });
    const value = {
      defaultCurrency: row?.defaultCurrency ?? 'eur',
      free: pickLimits(row?.freeLimits), starter: pickLimits(row?.starterLimits), premium: pickLimits(row?.premiumLimits), enterprise: pickLimits(row?.enterpriseLimits),
      taxEnabled: row?.taxEnabled ?? false,
      creditPacks: storedPacks(row?.creditPacks), creditRates: storedRates(row?.creditRates),
      creditTaxBehavior: row?.creditTaxBehavior === 'inclusive' ? 'inclusive' as const : 'exclusive' as const,
    };
    this.cached = { at: Date.now(), value };
    return value;
  }

  invalidate() { this.cached = undefined; }

  entitlementsOf(org: EntitlementFields): Entitlements { return entitlementsOf(org); }

  /** Effective limits (ingestion, usage page, project creation): explicit plan values first, then the hosted plan's allowance. */
  async limitsFor(org: EntitlementFields & { plan?: { limits: unknown } | null }): Promise<OrgLimits> {
    const base = limitsOf(org.plan);
    if (config.tenancyMode !== 'multi') { // self-hosted: no quota, no project cap (ingest_rps stays: it protects the process, not a plan)
      const out: OrgLimits = { ...base };
      for (const k of QUOTA_KEYS) delete out[k];
      delete out.projects;
      return out;
    }
    if (!this.hosted) return base;
    const s = await this.settings();
    const { plan } = entitlementsOf(org);
    return mergeLimits(base, s[plan], PLAN_PROJECTS[plan]);
  }

  /**
   * Does the subscription of this organization include the module? Only meaningful on the hosted offer: elsewhere there is no
   * subscription, so the answer is false and the instance licence (ModuleGate) decides. Read from the database at every call
   * (no cache): a webhook that changes or cancels the plan takes effect on the next request.
   */
  async hasModule(orgId: string, key: string): Promise<boolean> {
    if (!this.hosted || !isModuleKey(key)) return false;
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: FIELDS });
    return !!org && entitlementsOf(org).modules.includes(key);
  }

  /** Seats in use: members plus the invitations still open (an invitation holds its seat until it is accepted, revoked or expired). */
  async seatsUsed(orgId: string, db: Pick<Tx, 'membership' | 'invitation'> = this.prisma): Promise<{ members: number; invitations: number }> {
    const [members, invitations] = await Promise.all([
      db.membership.count({ where: { organizationId: orgId } }),
      db.invitation.count({ where: { organizationId: orgId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    return { members, invitations };
  }

  /**
   * Called before a member is added (invitation, acceptance, SSO sign-in). Hosted Enterprise with a seat cap: refused with a 402
   * `seats_exhausted` as long as the paid seats are not raised. `holdsSeat`: the invitation being accepted already counts in the
   * invitations, so accepting it needs one free seat besides it only when the member count itself is at the cap.
   */
  async assertSeatFree(orgId: string, opts: { holdsSeat?: boolean } = {}, db: Pick<Tx, 'organization' | 'membership' | 'invitation'> = this.prisma): Promise<void> {
    if (!this.hosted) return;
    const org = await db.organization.findUnique({ where: { id: orgId }, select: FIELDS });
    const seats = org ? entitlementsOf(org).seats : null;
    if (seats === null) return;
    const used = await this.seatsUsed(orgId, db);
    const taken = opts.holdsSeat ? used.members + used.invitations - 1 : used.members + used.invitations;
    if (taken >= seats) throw new SeatsExhaustedException(seats);
  }

  /**
   * The seat check and the write that takes the seat (invitation, membership) in one transaction, under the billing lock of the
   * organization: two requests for the last seat, or a request racing a change of the subscription, are serialized, so the second
   * one sees the first one's seat and is refused. Without a seat cap (self-hosted, Premium) the lock is still taken: it is cheap.
   * `alreadyMember`: the person already has a seat, so nothing is checked (re-login, accepting an invitation for an existing member).
   */
  async withSeat<T>(orgId: string, opts: { holdsSeat?: boolean; alreadyMember?: (tx: Tx) => Promise<boolean> }, write: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.withOrg(orgId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(orgId)}))`;
      if (!(await opts.alreadyMember?.(tx))) await this.assertSeatFree(orgId, { holdsSeat: opts.holdsSeat }, tx);
      return write(tx);
    });
  }
}
