import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { Request } from 'express';
import { config } from '../config.js';
import type { TenantStore } from '../core/tenant-context.js';
import { MinRole, Public, Tenant } from '../auth/decorators.js';
import { BillingService } from './billing.service.js';
import { verifyStripeSignature } from './stripe.js';

class CheckoutDto {
  @ApiProperty() @IsUUID() planId: string;
}

@ApiTags('billing')
@Controller('api/v1')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  /** Public price list (pricing page, sign-up). */
  @Public()
  @Get('billing/plans')
  async plans() {
    return { enabled: this.billing.enabled, plans: this.billing.enabled ? await this.billing.plans() : [] };
  }

  @Get('organizations/:orgId/billing')
  status(@Param('orgId') orgId: string) {
    return this.billing.status(orgId);
  }

  @MinRole('owner')
  @Post('organizations/:orgId/billing/checkout')
  checkout(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CheckoutDto) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Only the organization owner can subscribe');
    return this.billing.checkout(orgId, dto.planId, p.id);
  }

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
