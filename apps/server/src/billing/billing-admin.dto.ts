import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min, NotEquals, ValidateIf } from 'class-validator';

const QUOTAS = '{ events_per_month, replay_sessions_per_month, replay_bytes_per_month } — non-negative integers; absent = unlimited';

export class BillingSettingsDto {
  @ApiPropertyOptional({ description: 'Currency shown first on the pricing page (must be one the catalog offers)' }) @IsOptional() @Matches(/^[a-zA-Z]{3}$/) defaultCurrency?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Free allowance of every organization: ${QUOTAS}` }) @IsOptional() @IsObject() freeLimits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Allowance of the Starter plan: ${QUOTAS}` }) @IsOptional() @IsObject() starterLimits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Allowance of the Premium plan: ${QUOTAS}` }) @IsOptional() @IsObject() premiumLimits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Allowance of the Enterprise plan: ${QUOTAS}` }) @IsOptional() @IsObject() enterpriseLimits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, description: 'Credit packs: [{ id, points, prices: { <currency>: <amount in cents> } }], at most 6' }) @ValidateIf((o: BillingSettingsDto) => o.creditPacks !== undefined) @IsArray() creditPacks?: unknown[];
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Points per unit of extra usage: { events_per_1000, replay_session, replay_100mb }, whole numbers >= 0' }) @ValidateIf((o: BillingSettingsDto) => o.creditRates !== undefined) @IsObject() creditRates?: Record<string, unknown>;
  @ApiPropertyOptional({ enum: ['exclusive', 'inclusive'], description: 'Tax behavior of the pack prices when Stripe Tax is on' }) @ValidateIf((o: BillingSettingsDto) => o.creditTaxBehavior !== undefined) @IsIn(['exclusive', 'inclusive']) creditTaxBehavior?: 'exclusive' | 'inclusive';
  @ApiPropertyOptional({ description: 'Stripe Tax on new Checkout sessions (automatic tax, billing address and tax id collection). Needs Stripe Tax set up in the Stripe account first' }) @ValidateIf((o: BillingSettingsDto) => o.taxEnabled !== undefined) @IsBoolean() taxEnabled?: boolean;
}

export class BillingPriceDto {
  @ApiProperty({ description: '`starter`, `premium` or `enterprise`' }) @IsString() @Length(1, 60) productKey: string;
  @ApiProperty({ description: 'Stripe recurring monthly price id; currency and amount are read from Stripe' }) @Matches(/^price_\w+$/) stripePriceId: string;
}

export class BillingProductDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 400) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class CreditGrantDto {
  @ApiProperty({ description: 'Points to add (negative to remove), not 0' }) @IsInt() @Min(-1_000_000_000) @Max(1_000_000_000) @NotEquals(0) points: number;
  @ApiProperty({ description: 'Why, kept in the credit history of the organization' }) @IsString() @Length(1, 200) reason: string;
}
