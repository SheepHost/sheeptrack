import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Length, Matches, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { RevenueSettingDto } from '../analytics/dto.js';
import { API_KEY_SCOPES } from '../auth/scopes.js';
import { IsTimeZone } from '../core/timezone.js';
import { ROLES, type RoleName } from '../orgs/dto.js';
import { BASE_REPLAY_MAX_DAYS } from '../retention/replay-retention.js';
import { HasValidMaskSelectors } from './selector.js';

export class RotatePublicKeyDto {
  @ApiPropertyOptional({ default: 7, description: 'Days the previous pk_ key keeps working (0 = revoke at once)' })
  @IsOptional() @IsInt() @Min(0) @Max(30) overlapDays?: number;
}


/** Optional, but not nullable: `IsOptional` also lets `null` through, which the required columns refuse (a 500). Only replayQuotaMonth (= no quota) and revenue (= not set up) take null. */
const Optional = () => ValidateIf((_o: unknown, v: unknown) => v !== undefined);

export class ProjectFieldsDto {
  @ApiPropertyOptional({ type: [String], description: 'Web origins, e.g. https://www.example.com or https://*.example.com' })
  @Optional() @IsArray() @ArrayMaxSize(100) @Matches(/^(\*|https?:\/\/(\*\.)?[a-z0-9.-]+(:\d+)?)$/i, { each: true }) allowedOrigins?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Mobile app ids accepted through X-App-Id' })
  @Optional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @Length(1, 200, { each: true }) allowedAppIds?: string[];
  @ApiPropertyOptional({ example: 'Europe/Paris', description: 'IANA time zone: day and week buckets of the analyses are computed in it' }) @Optional() @IsString() @Length(1, 64) @IsTimeZone() timezone?: string;
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @Optional() @IsIn(['prod', 'dev']) environmentDefault?: 'prod' | 'dev';
  @ApiPropertyOptional() @Optional() @IsNumber() @Min(0) @Max(1) eventSampleRate?: number;
  @ApiPropertyOptional() @Optional() @IsNumber() @Min(0) @Max(1) sessionSampleRate?: number;
  @ApiPropertyOptional() @Optional() @IsNumber() @Min(0) @Max(1) replaySampleRate?: number;
  @ApiPropertyOptional({ description: 'Days of events kept, 1 to 3650. With exempt measurement on, a change above 760 days is refused (a longer duration already saved is kept)' }) @Optional() @IsInt() @Min(1) @Max(3650) retentionEventsDays?: number;
  @ApiPropertyOptional({ description: 'Days of replay kept, 1 to 90. Longer needs the extended_replay module (see the extended-replay route)' }) @Optional() @IsInt() @Min(1) @Max(BASE_REPLAY_MAX_DAYS) retentionReplayDays?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) @Max(2_147_483_647) replayQuotaMonth?: number | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'RemoteConfig.replay overrides, plus replay.live (false = no live view in the dashboard) { replay: { enabled, live, triggers, mask, wifi_only, canvas, cross_origin_iframes } }' })
  @Optional() @IsObject() @HasValidMaskSelectors() settings?: Record<string, unknown>;
  @ApiPropertyOptional({ type: RevenueSettingDto, nullable: true, description: 'Purchase event, amount and currency used for the revenue figures; null = not set up' })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => RevenueSettingDto) revenue?: RevenueSettingDto | null;
}

export class CreateProjectDto extends ProjectFieldsDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
}

export class UpdateProjectDto extends ProjectFieldsDto {
  @ApiPropertyOptional() @Optional() @IsString() @Length(1, 100) name?: string;
}

export class CreateApiKeyDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
  @ApiProperty({ enum: API_KEY_SCOPES, isArray: true, description: 'read / write: every resource. <resource>:read / <resource>:write: one area only. export, sourcemaps: standalone.' })
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsIn(API_KEY_SCOPES, { each: true }) scopes: string[];
}

export class ProjectRoleDto {
  @ApiProperty({ enum: ROLES.filter((r) => r !== 'owner') }) @IsIn(ROLES.filter((r) => r !== 'owner')) role: Exclude<RoleName, 'owner'>;
}
