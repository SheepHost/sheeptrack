import { ForbiddenException, Injectable } from '@nestjs/common';
import { config } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import { limitsOf, type OrgLimits } from '../core/usage.service.js';
import {
  entitlementsOf, isModuleKey, mergeLimits, pickLimits, quotaFor, QUOTA_KEYS,
  type BillingModuleKey, type EntitlementFields, type Entitlements, type Limits,
} from './catalog.js';

/** Extension point for self-hosted (and billing-less) instances: the license of the `ee/` modules (plan 2) plugs in here. */
export interface LicenseProvider { hasModule(key: BillingModuleKey): boolean }

export interface BillingSettingsView { defaultCurrency: string; free: Limits; perProject: Limits }

const SETTINGS_TTL_MS = 30_000;

/**
 * What an organization may do: quotas, number of projects, premium modules.
 *  - self-hosted (TENANCY_MODE != multi): never any project or quota limit; modules depend on the license;
 *  - multi without Stripe: only the limits of the assigned plan (as before), modules depend on the license;
 *  - multi with Stripe (the hosted offer): 1 free project + free allowance, plus the paid projects and modules of the subscription.
 */
@Injectable()
export class EntitlementsService {
  private license: LicenseProvider = { hasModule: () => false };
  private cached?: { at: number; value: BillingSettingsView };

  constructor(private readonly prisma: PrismaService) {}

  /** Hosted offer with self-serve billing. */
  get hosted() { return !!config.stripe && config.tenancyMode === 'multi'; }

  setLicenseProvider(p: LicenseProvider) { this.license = p; }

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

  /** Is the premium module available to this organization? The single question every module asks. */
  async hasModule(orgId: string, key: string): Promise<boolean> {
    if (!isModuleKey(key)) return false;
    if (!this.hosted) return this.license.hasModule(key);
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: { billingStatus: true, paidProjects: true, billingModules: true, retainedPaidProjects: true, retainedModules: true, retainedUntil: true },
    });
    return !!org && entitlementsOf(org).modules.includes(key);
  }

  /** 403 with a stable body when the module is not paid (or not licensed). */
  async requireModule(orgId: string, key: BillingModuleKey): Promise<void> {
    if (await this.hasModule(orgId, key)) return;
    throw new ForbiddenException({
      statusCode: 403, error: 'module_not_available', module: key,
      message: `The "${key}" module is not enabled for this organization. ${this.hosted ? 'Add it from the billing page.' : 'It requires a license.'}`,
    });
  }
}
