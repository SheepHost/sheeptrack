import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsObject, IsOptional, IsString, Length, Matches } from 'class-validator';

const QUOTAS = '{ events_per_month, replay_sessions_per_month, replay_bytes_per_month } — non-negative integers; absent = unlimited';

export class BillingSettingsDto {
  @ApiPropertyOptional({ description: 'Currency shown first on the pricing page (must be one the catalog offers)' }) @IsOptional() @Matches(/^[a-zA-Z]{3}$/) defaultCurrency?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Free allowance of every organization: ${QUOTAS}` }) @IsOptional() @IsObject() freeLimits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: `Added per paid project: ${QUOTAS}` }) @IsOptional() @IsObject() projectLimits?: Record<string, unknown>;
}

export class BillingPriceDto {
  @ApiProperty({ description: '`project` or a module key' }) @IsString() @Length(1, 60) productKey: string;
  @ApiProperty({ description: 'Stripe recurring monthly price id; currency and amount are read from Stripe' }) @Matches(/^price_\w+$/) stripePriceId: string;
}

export class BillingProductDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 400) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}
