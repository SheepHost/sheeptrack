import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsObject, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class CreateFlagDto {
  @ApiProperty({ description: 'Unique per project and environment' })
  @IsString() @Matches(/^[A-Za-z0-9_.:-]{1,100}$/, { message: 'key must be 1..100 characters of A-Z a-z 0-9 _ . : -' }) key: string;
  @ApiPropertyOptional({ enum: ['prod', 'dev'], default: 'prod' }) @IsOptional() @IsIn(['prod', 'dev']) environment?: 'prod' | 'dev';
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 200) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 2000) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
  @ApiPropertyOptional({ type: 'array', items: { type: 'object', additionalProperties: true }, description: 'ConditionGroup[] of @sheeptrack/protocol: { conditions: [{ property, operator, value }], rollout_percent?, variant? }' })
  @IsOptional() @IsArray() filters?: unknown[];
  @ApiPropertyOptional({ description: '0..100, stable per distinct id' }) @IsOptional() @IsNumber() @Min(0) @Max(100) rolloutPercent?: number;
  @ApiPropertyOptional({ nullable: true, type: 'array', items: { type: 'object', additionalProperties: true }, description: '[{ key, weight }], weights sum to 100' })
  @IsOptional() @IsArray() variants?: unknown[] | null;
  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true, description: 'JSON payload by variant key, or "true" for boolean flags' })
  @IsOptional() @IsObject() payloads?: Record<string, unknown> | null;
  @ApiPropertyOptional({ nullable: true, description: 'Activation date (FR-FLG-13)' }) @IsOptional() @IsISO8601({ strict: true }) scheduleOn?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Deactivation date (FR-FLG-13)' }) @IsOptional() @IsISO8601({ strict: true }) scheduleOff?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Key of a flag of the same environment that must be active' }) @IsOptional() @IsString() @Length(1, 100) dependsOn?: string | null;
}

export class UpdateFlagDto extends PartialType(OmitType(CreateFlagDto, ['key', 'environment'] as const)) {
  @ApiPropertyOptional({ description: 'Version of the flag the change was made on: 409 when the flag has changed since, instead of overwriting that change. Not checked when absent' })
  @IsOptional() @IsInt() @Min(1) @Max(2_147_483_647) expectedVersion?: number;
}

export class ToggleFlagDto {
  @ApiPropertyOptional({ description: 'Target state; the current state is inverted when absent. Always send it from an automation: a retried call without it flips the flag back' }) @IsOptional() @IsBoolean() active?: boolean;
}

export class RollbackFlagDto {
  @ApiProperty({ description: 'History version to restore (its "after" state)' }) @IsInt() @Min(1) @Max(2_147_483_647) version: number;
}

export class EvaluateFlagDto {
  @ApiProperty({ description: 'The person: their stored traits and cohorts are applied, as for the SDK' }) @IsString() @Length(1, 200) distinctId: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Properties sent by the client (country included: the SDK gets it from GeoIP). Stored traits win over them; distinct_id and email are never taken from here' })
  @IsOptional() @IsObject() properties?: Record<string, unknown>;
}

export class ListFlagsQuery {
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: 'prod' | 'dev';
  @ApiPropertyOptional({ enum: ['true', 'false'] }) @IsOptional() @IsIn(['true', 'false']) active?: 'true' | 'false';
  @ApiPropertyOptional({ description: 'Substring of key or name' }) @IsOptional() @IsString() @Length(1, 100) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) updatedAfter?: string;
  @ApiPropertyOptional() @IsOptional() @IsISO8601({ strict: true }) updatedBefore?: string;
  @ApiPropertyOptional({ default: 500, maximum: 500, description: 'Flags per page' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
  @ApiPropertyOptional({ description: 'Value of the X-Next-Cursor header of the previous page (opaque; 400 when it is not one). Same filters as that page' }) @IsOptional() @IsString() @Length(1, 300) cursor?: string;
}
