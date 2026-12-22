import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { config } from '../config.js';
import type { TenantStore } from '../core/tenant-context.js';
import { MinRole, Public, Tenant, NoCapability } from '../auth/decorators.js';
import { BillingService } from './billing.service.js';
import { CreditsService } from './credits.service.js';
import { MAX_SEATS, MIN_SEATS, SOLD_PLANS, SOLD_PLANS_TEXT, type SoldPlan } from './catalog.js';
import { verifyStripeSignature } from './stripe.js';

/** The order of a subscription: a plan, a currency and, for Enterprise, the number of seats. */
class OrderDto {
  @ApiProperty({ enum: SOLD_PLANS, description: 'Plan to subscribe to or switch to' })
  @IsIn(SOLD_PLANS) plan: SoldPlan;
  @ApiProperty({ required: false, description: 'ISO currency code, case-insensitive; default: the catalog default currency (checkout) or the subscription currency (change)' })
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @ApiProperty({ required: false, description: `Enterprise only: paid seats, at least ${MIN_SEATS} and at least the number of members (default: the members, at least ${MIN_SEATS}). Ignored for the other plans` })
  @IsOptional() @IsInt() @Min(1) @Max(MAX_SEATS) seats?: number;
}

class CheckoutDto {
  @ApiProperty({ required: false, enum: SOLD_PLANS }) @IsOptional() @IsIn(SOLD_PLANS) plan?: SoldPlan;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsInt() @Min(1) @Max(MAX_SEATS) seats?: number;
  @ApiProperty({ required: false, description: 'Legacy: subscribe to an operator plan instead (GET /billing/plans)' })
  @IsOptional() @IsUUID() planId?: string;
}

class CreditsToggleDto {
  @ApiProperty({ description: 'Use credit points for usage beyond the monthly quotas (Premium and Enterprise only)' }) @IsBoolean() enabled: boolean;
}

class CreditsCheckoutDto {
  @ApiProperty({ description: 'Id of a credit pack (GET …/billing, credits.packs)' }) @IsString() @Matches(/^[a-z0-9_-]{1,20}$/) pack: string;
}

class LedgerQueryDto {
  @ApiProperty({ required: false, description: 'nextCursor of the previous page' }) @IsOptional() @IsUUID() cursor?: string;
}

@ApiTags('billing')
@Controller('api/v1')
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly credits: CreditsService) {}

  /**
   * Legacy public price list. Operator plans with a Stripe price are special agreements, offered only to the organization they are
   * assigned to (`plans` in GET /organizations/:orgId/billing), so this list is always empty: the public offer is GET /billing/catalog.
   */
  @Public()
  @Get('billing/plans')
  plans() {
    return { enabled: this.billing.enabled, plans: [] };
  }

  /** Public catalog: the free, starter (once it has a price), premium and enterprise plans with prices per currency, allowances, modules and project cap. */
  @Public()
  @Get('billing/catalog')
  catalog() {
    return this.billing.catalog();
  }

  @NoCapability()
  @Get('organizations/:orgId/billing')
  status(@Param('orgId') orgId: string) {
    return this.billing.status(orgId);
  }

  @NoCapability()
  @MinRole('owner')
  @Post('organizations/:orgId/billing/checkout')
  checkout(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CheckoutDto) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Only the organization owner can subscribe');
    if (dto.planId) return this.billing.checkoutPlan(orgId, dto.planId, p.id);
    if (!dto.plan) throw new BadRequestException(`plan is required (${SOLD_PLANS_TEXT})`);
    return this.billing.checkout(orgId, dto, p.id);
  }

  /** Moves the live subscription to a plan (and seats for Enterprise). Decreases apply at the period end. */
  @NoCapability()
  @MinRole('owner')
  @Patch('organizations/:orgId/billing/subscription')
  updateSubscription(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: OrderDto) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Only the organization owner can change the subscription');
    return this.billing.updateSubscription(orgId, dto, p.id);
  }

  /** Switches extra usage paid with credit points on or off (owner). On needs a paid plan (402 paid_plan_required). */
  @NoCapability()
  @MinRole('owner')
  @Put('organizations/:orgId/billing/credits')
  setCredits(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CreditsToggleDto) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Only the organization owner can change credits');
    return this.credits.setEnabled(orgId, dto.enabled, p.id);
  }

  /** Stripe Checkout for a credit pack (owner, paid plan). The points are added when Stripe confirms the payment. */
  @NoCapability()
  @MinRole('owner')
  @Post('organizations/:orgId/billing/credits/checkout')
  buyCredits(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CreditsCheckoutDto) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Only the organization owner can buy credits');
    return this.credits.checkout(orgId, dto.pack, p.id);
  }

  /** Credit history (purchases, usage, refunds, operator grants), newest first. */
  @NoCapability()
  @Get('organizations/:orgId/billing/credits/ledger')
  creditLedger(@Param('orgId') orgId: string, @Query() q: LedgerQueryDto) {
    return this.credits.ledger(orgId, q.cursor);
  }

  @NoCapability()
  @MinRole('owner')
  @Post('organizations/:orgId/billing/portal')
  portal(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    if (t.principal!.kind !== 'user' || t.principal!.support) throw new ForbiddenException('Only the organization owner can manage billing');
    return this.billing.portal(orgId);
  }

  /** Stripe webhook; the raw body is kept by app.ts for the signature. */
  @Public()
  @Post('billing/webhook')
  @HttpCode(200)
  async webhook(@Req() req: Request, @Headers('stripe-signature') signature?: string) {
    if (!this.billing.enabled) throw new BadRequestException('Billing is not enabled');
    const raw = req.body;
    if (!Buffer.isBuffer(raw) || !verifyStripeSignature(raw, signature, config.stripe!.webhookSecret)) throw new BadRequestException('Invalid signature');
    await this.billing.handle(JSON.parse(raw.toString('utf8')));
    return { received: true };
  }
}
