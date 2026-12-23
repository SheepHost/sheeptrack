import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { NoTenant, Operator, Tenant } from '../auth/decorators.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { RefusedException } from '../core/refused.exception.js';
import { BillingPriceDto, BillingProductDto, BillingSettingsDto, CreditGrantDto } from '../billing/billing-admin.dto.js';
import { CreditSettingsError, parseCreditPacks, parseCreditRates } from '../billing/credits.js';
import { CreditsService } from '../billing/credits.service.js';
import { BillingService, PAID, renewing } from '../billing/billing.service.js';
import { QUOTA_KEYS, SOLD_PLANS_TEXT, isSoldPlan } from '../billing/catalog.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { config } from '../config.js';
import { ImpersonateDto, OperatorOrgDto, PlanDto, RequestDeletionDto, UpdatePlanDto } from './lifecycle.dto.js';
import { OperatorAdminService } from './operator-admin.service.js';
import { parseOrgListQuery } from './operator-stats.js';

const LIMIT_KEYS = ['ingest_rps', 'events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month', 'projects'];
const SUPPORT_SESSION_MAX_S = 8 * 3600;
const dbCode = (e: unknown) => (e as { code?: string } | null)?.code;

/** limits: known keys, non-negative integers (null = unlimited). features: booleans. Throws 400 otherwise. */
export function validatePlanJson(limits?: Record<string, unknown>, features?: Record<string, unknown>) {
  const bad = (m: string) => new HttpException(m, HttpStatus.BAD_REQUEST);
  for (const [k, v] of Object.entries(limits ?? {})) {
    if (!LIMIT_KEYS.includes(k)) throw bad(`unknown limit "${k}"`);
    if (v !== null && !(Number.isInteger(v) && (v as number) >= 0)) throw bad(`limit "${k}" must be a non-negative integer or null`);
  }
  for (const [k, v] of Object.entries(features ?? {})) if (typeof v !== 'boolean') throw bad(`feature "${k}" must be a boolean`);
}

/** Instance operator (OPERATOR_EMAILS): plans, organizations, support "log in as". */
@ApiTags('operator')
@NoTenant()
@Operator()
@Controller('api/v1/operator')
export class OperatorController {
  constructor(
    private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly audit: AuditService,
    private readonly billing: BillingService, private readonly entitlements: EntitlementsService, private readonly admin: OperatorAdminService,
    private readonly credits: CreditsService,
  ) {}

  /** The caller was already checked by the global guard (@Operator() on the class): this only narrows the principal type. */
  private operator(t: TenantStore) {
    const p = t.principal;
    if (p?.kind !== 'user') throw new ForbiddenException();
    return p;
  }

  // ---- plans (FR-ORG-07); changes reach ingestion within its 30 s cache, no restart ----
  @Get('plans')
  async plans() {
    return this.prisma.plan.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { organizations: true } } } });
  }

  @Post('plans')
  async createPlan(@Tenant() t: TenantStore, @Body() dto: PlanDto) {
    const p = this.operator(t);
    validatePlanJson(dto.limits, dto.features);
    const plan = await this.prisma.plan.create({ data: { name: dto.name, limits: (dto.limits ?? {}) as object, features: (dto.features ?? {}) as object, stripePriceId: dto.stripePriceId, monthlyPriceCents: dto.monthlyPriceCents } })
      .catch(() => { throw new HttpException('Plan name or Stripe price already used', HttpStatus.CONFLICT); });
    await this.admin.log(p.id, 'operator.plan.create', plan.id, { name: plan.name });
    return plan;
  }

  @Patch('plans/:id')
  async updatePlan(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlanDto) {
    const p = this.operator(t);
    validatePlanJson(dto.limits, dto.features);
    if (dto.stripePriceId !== undefined) {
      // The webhook recognizes a legacy subscription by the plan's Stripe price: changing it under a paying organization would send
      // that organization to the default plan on its next event, while Stripe keeps charging the old price.
      const current = await this.prisma.plan.findUnique({ where: { id }, select: { stripePriceId: true } });
      if (!current) throw new NotFoundException();
      if (current.stripePriceId && current.stripePriceId !== dto.stripePriceId) {
        const paying = await this.prisma.organization.count({ where: { planId: id, stripeSubscriptionId: { not: null }, billingStatus: { in: [...PAID] } } });
        if (paying) throw new HttpException({ statusCode: 409, message: 'Organizations pay for this plan at its current Stripe price: create another plan for the new price', organizations: paying }, HttpStatus.CONFLICT);
      }
    }
    const plan = await this.prisma.plan.update({ where: { id }, data: { name: dto.name, limits: dto.limits as object | undefined, features: dto.features as object | undefined, stripePriceId: dto.stripePriceId, monthlyPriceCents: dto.monthlyPriceCents } })
      .catch((e) => { throw dbCode(e) === 'P2002' ? new HttpException('Plan name or Stripe price already used', HttpStatus.CONFLICT) : new NotFoundException(); });
    await this.admin.log(p.id, 'operator.plan.update', id, { fields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) });
    return plan;
  }

  /** Refused while organizations use the plan: the answer says how many, so the dashboard can tell the operator. */
  @Delete('plans/:id')
  @HttpCode(204)
  async deletePlan(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string) {
    const p = this.operator(t);
    const inUse = (n: number) => new HttpException({ statusCode: 409, message: 'Plan is still used by organizations', organizations: n }, HttpStatus.CONFLICT);
    const used = await this.prisma.organization.count({ where: { planId: id } });
    if (used) throw inUse(used);
    // An organization may pick the plan between the count and the delete: the foreign key then refuses (P2003), not a 500.
    const plan = await this.prisma.plan.delete({ where: { id } }).catch(async (e) => { throw dbCode(e) === 'P2003' ? inUse(await this.prisma.organization.count({ where: { planId: id } })) : new NotFoundException(); });
    await this.admin.log(p.id, 'operator.plan.delete', id, { name: plan.name });
  }

  // ---- hosted-offer catalog (Starter, Premium and Enterprise plans): allowances, products, Stripe prices ----
  @Get('billing')
  async billingCatalog() {
    return {
      settings: await this.prisma.billingSettings.findUnique({ where: { id: 'default' } }),
      products: await this.prisma.billingProduct.findMany({ orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], include: { prices: { orderBy: { createdAt: 'asc' } } } }),
    };
  }

  /** Allowances are validated as the plan limits are: known keys, non-negative integers. */
  /** Stripe configuration as the server sees it (keys present or not, test or live mode, prices read): never the keys themselves. */
  @Get('billing/status')
  async billingConfig() {
    return this.admin.billingStatus();
  }

  @Patch('billing/settings')
  async updateBillingSettings(@Tenant() t: TenantStore, @Body() dto: BillingSettingsDto) {
    const p = this.operator(t);
    for (const limits of [dto.freeLimits, dto.starterLimits, dto.premiumLimits, dto.enterpriseLimits]) {
      for (const [k, v] of Object.entries(limits ?? {})) {
        if (!QUOTA_KEYS.includes(k as never)) throw new HttpException(`unknown limit "${k}"`, HttpStatus.BAD_REQUEST);
        if (!(Number.isInteger(v) && (v as number) >= 0)) throw new HttpException(`limit "${k}" must be a non-negative integer (leave it out for unlimited)`, HttpStatus.BAD_REQUEST);
      }
    }
    let creditPacks: object | undefined, creditRates: object | undefined;
    try {
      if (dto.creditPacks !== undefined) creditPacks = parseCreditPacks(dto.creditPacks);
      if (dto.creditRates !== undefined) creditRates = parseCreditRates(dto.creditRates);
    } catch (e) {
      if (e instanceof CreditSettingsError) throw new HttpException(e.message, HttpStatus.BAD_REQUEST);
      throw e;
    }
    const row = await this.prisma.billingSettings.update({
      where: { id: 'default' },
      data: { creditPacks, creditRates, creditTaxBehavior: dto.creditTaxBehavior, defaultCurrency: dto.defaultCurrency?.toLowerCase(), freeLimits: dto.freeLimits as object | undefined, starterLimits: dto.starterLimits as object | undefined, premiumLimits: dto.premiumLimits as object | undefined, enterpriseLimits: dto.enterpriseLimits as object | undefined, taxEnabled: dto.taxEnabled },
    });
    this.entitlements.invalidate();
    await this.admin.log(p.id, 'operator.billing.settings', null, { fields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) });
    return row;
  }

  @Patch('billing/products/:key')
  async updateBillingProduct(@Tenant() t: TenantStore, @Param('key') key: string, @Body() dto: BillingProductDto) {
    const p = this.operator(t);
    const row = await this.prisma.billingProduct.update({ where: { key }, data: dto }).catch(() => { throw new NotFoundException(); });
    await this.admin.log(p.id, 'operator.billing.product', key, { fields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined) });
    return row;
  }

  /**
   * Registers a Stripe price for a product; its currency and amount are read from Stripe at once (never typed in). A price removed
   * earlier is put back on sale (same product only: the product of a price is what subscriptions at that price are entitled to).
   */
  @Post('billing/prices')
  async addBillingPrice(@Tenant() t: TenantStore, @Body() dto: BillingPriceDto) {
    const p = this.operator(t);
    if (!isSoldPlan(dto.productKey) || !(await this.prisma.billingProduct.findUnique({ where: { key: dto.productKey } }))) throw new HttpException(`unknown product "${dto.productKey}" (${SOLD_PLANS_TEXT})`, HttpStatus.BAD_REQUEST);
    const existing = await this.prisma.billingPrice.findUnique({ where: { stripePriceId: dto.stripePriceId } });
    if (existing && (!existing.removedAt || existing.productKey !== dto.productKey)) throw new RefusedException(HttpStatus.CONFLICT, 'price_registered', 'Stripe price already registered');
    if (existing) {
      const n = await this.prisma.billingPrice.updateMany({ where: { stripePriceId: dto.stripePriceId, removedAt: { not: null } }, data: { removedAt: null, refreshedAt: null } });
      if (!n.count) throw new RefusedException(HttpStatus.CONFLICT, 'price_registered', 'Stripe price already registered'); // put back by a concurrent request
    } else {
      await this.prisma.billingPrice.create({ data: { stripePriceId: dto.stripePriceId, productKey: dto.productKey } })
        .catch(() => { throw new RefusedException(HttpStatus.CONFLICT, 'price_registered', 'Stripe price already registered'); });
    }
    await this.billing.refreshPrices(true);
    await this.admin.log(p.id, existing ? 'operator.billing.price.restore' : 'operator.billing.price.add', dto.stripePriceId, { productKey: dto.productKey });
    return this.prisma.billingPrice.findUniqueOrThrow({ where: { stripePriceId: dto.stripePriceId } });
  }

  /**
   * Takes a price off sale. The row is kept (`removedAt`): subscriptions already billed at this price keep the plan it stands for
   * (Stripe keeps charging it), and a plan change replaces it with a price on sale. Deleting the row would make the webhook treat
   * the line as unknown and drop those organizations to the free tier.
   */
  @Delete('billing/prices/:id')
  @HttpCode(204)
  async removeBillingPrice(@Tenant() t: TenantStore, @Param('id') id: string) {
    const p = this.operator(t);
    const row = await this.prisma.billingPrice.findUnique({ where: { stripePriceId: id } });
    if (!row || row.removedAt) throw new NotFoundException();
    await this.prisma.billingPrice.update({ where: { stripePriceId: id }, data: { removedAt: new Date(), active: false } });
    await this.admin.log(p.id, 'operator.billing.price.remove', id, { productKey: row.productKey });
  }

  // ---- overview and journal ----
  @Get('overview')
  async overview() {
    return this.admin.overview();
  }

  /** The operator's own journal (newest first); `before` is the `nextBefore` of the previous page. */
  @Get('audit')
  async journal(@Query() q: Record<string, unknown>) {
    const limit = q.limit === undefined ? 25 : Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpException('"limit" must be an integer between 1 and 100', HttpStatus.BAD_REQUEST);
    let before: string | undefined;
    if (q.before !== undefined) {
      before = String(q.before);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(before)) throw new HttpException('"before" must be an entry id', HttpStatus.BAD_REQUEST);
    }
    return this.admin.audit(limit, before);
  }

  // ---- organizations ----
  /** Paginated, searchable (name, id, member e-mail), sortable; usage of the month and effective limits for the rows of the page. */
  @Get('organizations')
  async orgs(@Query() q: Record<string, unknown>) {
    return this.admin.list(parseOrgListQuery(q));
  }

  @Get('organizations/:id')
  async org(@Param('id', ParseUUIDPipe) id: string) {
    return this.admin.detail(id);
  }

  @Patch('organizations/:id')
  async updateOrg(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OperatorOrgDto) {
    const p = this.operator(t);
    if (dto.planId === undefined && dto.status === undefined) throw new HttpException('Nothing to change: send planId and/or status', HttpStatus.BAD_REQUEST);
    if (dto.planId && !(await this.prisma.plan.findUnique({ where: { id: dto.planId }, select: { id: true } }))) throw new HttpException('Unknown plan', HttpStatus.BAD_REQUEST);
    const before = await this.prisma.organization.findUnique({ where: { id }, select: { planId: true, status: true } });
    if (!before) throw new NotFoundException();
    const org = await this.prisma.organization.update({ where: { id }, data: { planId: dto.planId, status: dto.status }, omit: { aiApiKey: true } }).catch(() => { throw new NotFoundException(); });
    const changes = { planId: dto.planId ?? null, status: dto.status ?? null, from: before };
    await this.audit.log(id, p, 'operator.organization.update', id, changes);
    await this.admin.log(p.id, 'operator.organization.update', id, changes, id);
    return org;
  }

  /** Adds (or removes) credit points by hand, with a reason kept in the organization's credit history and in the operator journal. */
  @Post('organizations/:id/credits')
  @HttpCode(200)
  async grantCredits(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreditGrantDto) {
    const p = this.operator(t);
    const res = await this.credits.grant(id, dto.points, dto.reason, p.id);
    await this.admin.log(p.id, 'operator.organization.credits', id, { points: dto.points, reason: dto.reason, balance: res.balance }, id);
    return res;
  }

  /** Same grace period and same rule as the owner's request: a renewing subscription is cancelled first, so nobody is billed for a deleted organization. */
  @Post('organizations/:id/deletion')
  @HttpCode(200)
  async scheduleDeletion(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestDeletionDto) {
    const p = this.operator(t);
    const org = await this.prisma.organization.findUnique({ where: { id }, select: { stripeSubscriptionId: true, billingStatus: true, cancelAtPeriodEnd: true } });
    if (!org) throw new NotFoundException();
    if (renewing(org)) throw new ConflictException({ statusCode: 409, message: 'Cancel the subscription in Stripe first, then schedule the deletion', subscriptionActive: true });
    const now = new Date();
    const scheduled = new Date(now.getTime() + (dto.graceDays ?? config.orgDeletionGraceDays) * 86_400_000);
    await this.prisma.organization.update({ where: { id }, data: { deletionRequestedAt: now, deletionScheduledAt: scheduled } });
    await this.audit.log(id, p, 'operator.organization.deletion.schedule', id, { scheduledAt: scheduled.toISOString() });
    await this.admin.log(p.id, 'operator.organization.deletion.schedule', id, { scheduledAt: scheduled.toISOString() }, id);
    return { pending: true, requestedAt: now, scheduledAt: scheduled };
  }

  @Delete('organizations/:id/deletion')
  @HttpCode(204)
  async cancelDeletion(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string) {
    const p = this.operator(t);
    await this.prisma.organization.update({ where: { id }, data: { deletionRequestedAt: null, deletionScheduledAt: null } }).catch(() => { throw new NotFoundException(); });
    await this.audit.log(id, p, 'operator.organization.deletion.cancel', id);
    await this.admin.log(p.id, 'operator.organization.deletion.cancel', id, {}, id);
  }

  // ---- support "log in as" (FR-ORG-13) ----
  /** Needs an active grant of the organization's owner. The session is bound to that organization, expires with the grant, and is audited. */
  @Post('support/impersonate')
  @HttpCode(200)
  async impersonate(@Tenant() t: TenantStore, @Body() dto: ImpersonateDto, @Res({ passthrough: true }) res: Response) {
    const p = this.operator(t);
    const grant = await this.prisma.supportAccessGrant.findFirst({
      where: { organizationId: dto.organizationId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' },
    });
    const member = grant && await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: dto.userId, organizationId: dto.organizationId } } });
    if (!grant || !member) throw new ForbiddenException('No active support grant for this organization member');
    const expiresInSec = Math.max(1, Math.min(SUPPORT_SESSION_MAX_S, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)));
    await this.audit.log(dto.organizationId, p, 'support.impersonate', dto.userId, { grantId: grant.id });
    await this.admin.log(p.id, 'operator.support.impersonate', dto.userId, { grantId: grant.id }, dto.organizationId);
    await this.auth.issueSession(res, dto.userId, dto.organizationId, { operatorId: p.id, expiresInSec });
    return this.auth.me(dto.userId, dto.organizationId, { operatorId: p.id, expiresAt: Date.now() + expiresInSec * 1000 });
  }
}
