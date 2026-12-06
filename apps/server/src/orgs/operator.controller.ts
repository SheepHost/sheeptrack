import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { NoTenant, Tenant } from '../auth/decorators.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { BillingPriceDto, BillingProductDto, BillingSettingsDto } from '../billing/billing-admin.dto.js';
import { BillingService } from '../billing/billing.service.js';
import { QUOTA_KEYS } from '../billing/catalog.js';
import { isSoldPlan } from '../billing/catalog.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { ImpersonateDto, OperatorOrgDto, PlanDto, UpdatePlanDto } from './lifecycle.dto.js';

const LIMIT_KEYS = ['ingest_rps', 'events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month', 'projects'];
const SUPPORT_SESSION_MAX_S = 8 * 3600;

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
@Controller('api/v1/operator')
export class OperatorController {
  constructor(
    private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly audit: AuditService,
    private readonly billing: BillingService, private readonly entitlements: EntitlementsService,
  ) {}

  private async op(t: TenantStore) {
    const p = t.principal;
    if (p?.kind !== 'user' || p.support || !(await this.auth.isOperator(p.id))) throw new ForbiddenException();
    return p;
  }

  // ---- plans (FR-ORG-07); changes reach ingestion within its 30 s cache, no restart ----
  @Get('plans')
  async plans(@Tenant() t: TenantStore) {
    await this.op(t);
    return this.prisma.plan.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { organizations: true } } } });
  }

  @Post('plans')
  async createPlan(@Tenant() t: TenantStore, @Body() dto: PlanDto) {
    await this.op(t);
    validatePlanJson(dto.limits, dto.features);
    return this.prisma.plan.create({ data: { name: dto.name, limits: (dto.limits ?? {}) as object, features: (dto.features ?? {}) as object, stripePriceId: dto.stripePriceId, monthlyPriceCents: dto.monthlyPriceCents } })
      .catch(() => { throw new HttpException('Plan name or Stripe price already used', HttpStatus.CONFLICT); });
  }

  @Patch('plans/:id')
  async updatePlan(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePlanDto) {
    await this.op(t);
    validatePlanJson(dto.limits, dto.features);
    return this.prisma.plan.update({ where: { id }, data: { name: dto.name, limits: dto.limits as object | undefined, features: dto.features as object | undefined, stripePriceId: dto.stripePriceId, monthlyPriceCents: dto.monthlyPriceCents } })
      .catch(() => { throw new NotFoundException(); });
  }

  @Delete('plans/:id')
  @HttpCode(204)
  async deletePlan(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string) {
    await this.op(t);
    if (await this.prisma.organization.count({ where: { planId: id } })) throw new HttpException('Plan is still used by organizations', HttpStatus.CONFLICT);
    await this.prisma.plan.delete({ where: { id } }).catch(() => { throw new NotFoundException(); });
  }

  // ---- hosted-offer catalog (Premium and Enterprise plans): allowances, products, Stripe prices ----
  @Get('billing')
  async billingCatalog(@Tenant() t: TenantStore) {
    await this.op(t);
    return {
      settings: await this.prisma.billingSettings.findUnique({ where: { id: 'default' } }),
      products: await this.prisma.billingProduct.findMany({ orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], include: { prices: { orderBy: { createdAt: 'asc' } } } }),
    };
  }

  /** Allowances are validated as the plan limits are: known keys, non-negative integers. */
  @Patch('billing/settings')
  async updateBillingSettings(@Tenant() t: TenantStore, @Body() dto: BillingSettingsDto) {
    await this.op(t);
    for (const limits of [dto.freeLimits, dto.premiumLimits, dto.enterpriseLimits]) {
      for (const [k, v] of Object.entries(limits ?? {})) {
        if (!QUOTA_KEYS.includes(k as never)) throw new HttpException(`unknown limit "${k}"`, HttpStatus.BAD_REQUEST);
        if (!(Number.isInteger(v) && (v as number) >= 0)) throw new HttpException(`limit "${k}" must be a non-negative integer (leave it out for unlimited)`, HttpStatus.BAD_REQUEST);
      }
    }
    const row = await this.prisma.billingSettings.update({
      where: { id: 'default' },
      data: { defaultCurrency: dto.defaultCurrency?.toLowerCase(), freeLimits: dto.freeLimits as object | undefined, premiumLimits: dto.premiumLimits as object | undefined, enterpriseLimits: dto.enterpriseLimits as object | undefined },
    });
    this.entitlements.invalidate();
    return row;
  }

  @Patch('billing/products/:key')
  async updateBillingProduct(@Tenant() t: TenantStore, @Param('key') key: string, @Body() dto: BillingProductDto) {
    await this.op(t);
    return this.prisma.billingProduct.update({ where: { key }, data: dto }).catch(() => { throw new NotFoundException(); });
  }

  /** Registers a Stripe price for a product; its currency and amount are read from Stripe at once (never typed in). */
  @Post('billing/prices')
  async addBillingPrice(@Tenant() t: TenantStore, @Body() dto: BillingPriceDto) {
    await this.op(t);
    if (!isSoldPlan(dto.productKey) || !(await this.prisma.billingProduct.findUnique({ where: { key: dto.productKey } }))) throw new HttpException(`unknown product "${dto.productKey}" (premium or enterprise)`, HttpStatus.BAD_REQUEST);
    await this.prisma.billingPrice.create({ data: { stripePriceId: dto.stripePriceId, productKey: dto.productKey } })
      .catch(() => { throw new HttpException('Stripe price already registered', HttpStatus.CONFLICT); });
    await this.billing.refreshPrices(true);
    return this.prisma.billingPrice.findUniqueOrThrow({ where: { stripePriceId: dto.stripePriceId } });
  }

  @Delete('billing/prices/:id')
  @HttpCode(204)
  async removeBillingPrice(@Tenant() t: TenantStore, @Param('id') id: string) {
    await this.op(t);
    await this.prisma.billingPrice.delete({ where: { stripePriceId: id } }).catch(() => { throw new NotFoundException(); });
  }

  // ---- organizations ----
  @Get('organizations')
  async orgs(@Tenant() t: TenantStore) {
    await this.op(t);
    const rows = await this.prisma.organization.findMany({ orderBy: { createdAt: 'desc' }, take: 500, include: { plan: { select: { id: true, name: true } }, _count: { select: { memberships: true, projects: true } } } });
    return rows.map((o) => ({ id: o.id, name: o.name, status: o.status, plan: o.plan, members: o._count.memberships, projects: o._count.projects, createdAt: o.createdAt, deletionScheduledAt: o.deletionScheduledAt }));
  }

  @Patch('organizations/:id')
  async updateOrg(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OperatorOrgDto) {
    const p = await this.op(t);
    const org = await this.prisma.organization.update({ where: { id }, data: { planId: dto.planId, status: dto.status } }).catch(() => { throw new NotFoundException(); });
    await this.audit.log(id, p, 'operator.organization.update', id, { planId: dto.planId ?? null, status: dto.status ?? null });
    return org;
  }

  // ---- support "log in as" (FR-ORG-13) ----
  /** Needs an active grant of the organization's owner. The session is bound to that organization, expires with the grant, and is audited. */
  @Post('support/impersonate')
  @HttpCode(200)
  async impersonate(@Tenant() t: TenantStore, @Body() dto: ImpersonateDto, @Res({ passthrough: true }) res: Response) {
    const p = await this.op(t);
    const grant = await this.prisma.supportAccessGrant.findFirst({
      where: { organizationId: dto.organizationId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' },
    });
    const member = grant && await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: dto.userId, organizationId: dto.organizationId } } });
    if (!grant || !member) throw new ForbiddenException('No active support grant for this organization member');
    const expiresInSec = Math.max(1, Math.min(SUPPORT_SESSION_MAX_S, Math.floor((grant.expiresAt.getTime() - Date.now()) / 1000)));
    await this.audit.log(dto.organizationId, p, 'support.impersonate', dto.userId, { grantId: grant.id });
    await this.auth.issueSession(res, dto.userId, dto.organizationId, { operatorId: p.id, expiresInSec });
    return this.auth.me(dto.userId, dto.organizationId, { operatorId: p.id, expiresAt: Date.now() + expiresInSec * 1000 });
  }
}
