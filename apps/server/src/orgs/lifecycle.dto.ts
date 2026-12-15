import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class RequestDeletionDto {
  @ApiPropertyOptional({ description: 'Grace period in days (default ORG_DELETION_GRACE_DAYS)', minimum: 0, maximum: 90 })
  @IsOptional() @IsInt() @Min(0) @Max(90) graceDays?: number;
}

export class GrantSupportDto {
  @ApiPropertyOptional({ default: 24, minimum: 1, maximum: 168 })
  @IsOptional() @IsInt() @Min(1) @Max(168) hours?: number;
}

export class ImpersonateDto {
  @ApiProperty() @IsUUID() organizationId: string;
  @ApiProperty() @IsUUID() userId: string;
}

export class PlanDto {
  @ApiProperty() @IsString() @Length(1, 60) name: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: '{ ingest_rps, events_per_month, replay_sessions_per_month, replay_bytes_per_month, projects } — absent = unlimited' })
  @IsOptional() @IsObject() limits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Feature switches, e.g. { sso: false }' })
  @IsOptional() @IsObject() features?: Record<string, unknown>;
  @ApiPropertyOptional({ nullable: true, description: 'Stripe recurring price id (price_…): the organizations this plan is assigned to can pay for it themselves (checkout with planId); never listed to anyone else' })
  @IsOptional() @Matches(/^price_\w+$/) stripePriceId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Display price in cents per month' }) @IsOptional() @IsInt() @Min(0) @Max(2_147_483_647) monthlyPriceCents?: number | null;
}

export class UpdatePlanDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) name?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() limits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() features?: Record<string, unknown>;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Matches(/^price_\w+$/) stripePriceId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) @Max(2_147_483_647) monthlyPriceCents?: number | null;
}

export class OperatorOrgDto {
  @ApiPropertyOptional({ nullable: true, description: 'Plan id, or null for no plan' }) @IsOptional() @IsUUID() planId?: string | null;
  @ApiPropertyOptional({ enum: ['active', 'suspended'] }) @IsOptional() @Matches(/^(active|suspended)$/) status?: 'active' | 'suspended';
}
