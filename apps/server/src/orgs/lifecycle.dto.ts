import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';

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

export class SsoConnectionDto {
  @ApiProperty({ example: 'https://id.example.com' }) @IsString() @MaxLength(300) issuer: string;
  @ApiProperty() @IsString() @Length(1, 300) clientId: string;
  @ApiPropertyOptional({ description: 'Required on creation; stored AES-256-GCM encrypted and never returned' }) @IsOptional() @IsString() @Length(1, 500) clientSecret?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class DomainDto {
  @ApiProperty({ example: 'acme.com' }) @IsString() @Matches(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i) domain: string;
}

export class DomainEnforceDto {
  @ApiProperty() @IsBoolean() ssoEnforced: boolean;
}

export class PlanDto {
  @ApiProperty() @IsString() @Length(1, 60) name: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: '{ ingest_rps, events_per_month, replay_sessions_per_month, replay_bytes_per_month, projects } — absent = unlimited' })
  @IsOptional() @IsObject() limits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Feature switches, e.g. { sso: false }' })
  @IsOptional() @IsObject() features?: Record<string, unknown>;
  @ApiPropertyOptional({ nullable: true, description: 'Stripe recurring price id (price_…): offers the plan for self-serve checkout' })
  @IsOptional() @Matches(/^price_\w+$/) stripePriceId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Display price in cents per month' }) @IsOptional() @IsInt() @Min(0) monthlyPriceCents?: number | null;
}

export class UpdatePlanDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 60) name?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() limits?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() features?: Record<string, unknown>;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Matches(/^price_\w+$/) stripePriceId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) monthlyPriceCents?: number | null;
}

export class OperatorOrgDto {
  @ApiPropertyOptional({ nullable: true, description: 'Plan id, or null for no plan' }) @IsOptional() @IsUUID() planId?: string | null;
  @ApiPropertyOptional({ enum: ['active', 'suspended'] }) @IsOptional() @Matches(/^(active|suspended)$/) status?: 'active' | 'suspended';
}
