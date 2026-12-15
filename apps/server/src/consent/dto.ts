import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';

export class UpdateConsentDto {
  @ApiPropertyOptional({ type: 'array', items: { type: 'object', additionalProperties: true }, description: '[{ key: necessary|analytics|replay|personalization|marketing, required }]' })
  @IsOptional() @IsArray() categories?: unknown[];
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'By language (fr and en required): { title, body, accept_all, reject_all, customize, save, manage, categories }' })
  @IsOptional() @IsObject() texts?: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: '{ enabled, exempt_analytics, respect_gpc, validity_days (<= 395), regions: eu|always, style }. Merged field by field: a field that is absent or null keeps its current value (null no longer resets it to the default; send the default value to reset)' })
  @IsOptional() @IsObject() settings?: Record<string, unknown>;
}

export class LogsQuery {
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) consentId?: string;
  @ApiPropertyOptional({ enum: ['banner', 'api', 'sheet', 'withdraw'] }) @IsOptional() @IsIn(['banner', 'api', 'sheet', 'withdraw']) source?: string;
  @ApiPropertyOptional({ description: 'ISO country code' }) @IsOptional() @IsString() @Length(2, 2) country?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_147_483_647) policyVersion?: number;
  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ description: 'nextCursor of the previous page' }) @IsOptional() @IsUUID() cursor?: string;
}
