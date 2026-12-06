import { Injectable } from '@nestjs/common';
import { config } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import { limitsOf, type OrgLimits } from '../core/usage.service.js';
import {
  entitlementsOf, isModuleKey, mergeLimits, pickLimits, quotaFor, QUOTA_KEYS,
  type EntitlementFields, type Entitlements, type Limits,
} from './catalog.js';

export interface BillingSettingsView { defaultCurrency: string; free: Limits; perProject: Limits }

const SETTINGS_TTL_MS = 30_000;

/**
 * What an organization may do: quotas, number of projects, premium modules.
 *  - self-hosted (TENANCY_MODE != multi): never any project or quota limit;
 *  - multi without Stripe: only the limits of the assigned plan (as before);
 *  - multi with Stripe (the hosted offer): 1 free project + free allowance, plus the paid projects and modules of the subscription.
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
    const value = { defaultCurrency: row?.defaultCurrency ?? 'eur', free: pickLimits(row?.freeLimits), perProject: pickLimits(row?.projectLimits) };
    this.cached = { at: Date.now(), value };
    return value;
  }

  invalidate() { this.cached = undefined; }

  entitlementsOf(org: EntitlementFields): Entitlements { return entitlementsOf(org); }

  /** Effective limits (ingestion, usage page, project creation): plan values first, then the free allowance + paid projects. */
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
    const paid = entitlementsOf(org).paidProjects;
    return mergeLimits(base, quotaFor(s.free, s.perProject, paid), paid);
  }

  /**
   * Does the subscription of this organization include the module? Only meaningful on the hosted offer: elsewhere there is no
   * subscription, so the answer is false and the instance licence (ModuleGate) decides. Read from the database at every call
   * (no cache): a webhook that adds, removes or cancels a module takes effect on the next request.
   */
  async hasModule(orgId: string, key: string): Promise<boolean> {
    if (!this.hosted || !isModuleKey(key)) return false;
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { billingStatus: true, paidProjects: true, billingModules: true, retainedPaidProjects: true, retainedModules: true, retainedUntil: true },
    });
    return !!org && entitlementsOf(org).modules.includes(key);
  }
}
