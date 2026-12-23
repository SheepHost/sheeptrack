import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { PLAYLIST_KINDS, type PlaylistKind } from './replay-workflow.lib.js';

const bool = ['true', 'false'] as const;
export const SORTS = ['startedAt', 'durationMs', 'errorCount', 'frustrationScore'] as const;
const s = (max = 200) => [IsOptional(), IsString(), Length(1, max)];
const HEX_ID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
/** Comma-separated cohort ids. */
export const COHORT_IDS = new RegExp(`^${HEX_ID}(?:,${HEX_ID}){0,19}$`);
const apply = (...d: PropertyDecorator[]): PropertyDecorator => (t, k) => d.forEach((x) => x(t, k));

/** Filters of the session list (FR-RPW-07/14/16). Every filter is optional and they combine with AND. */
export class SessionsQuery {
  @ApiPropertyOptional({ description: 'Started after (ISO 8601)' }) @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional({ description: 'Started before (ISO 8601)' }) @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @ApiPropertyOptional({ description: 'Minimum duration, ms' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_147_483_647) durationMin?: number;
  @ApiPropertyOptional({ description: 'Maximum duration, ms' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_147_483_647) durationMax?: number;
  @ApiPropertyOptional({ description: 'ISO country codes, comma-separated (at most 50)' }) @IsOptional() @Matches(/^[A-Za-z]{2}(,[A-Za-z]{2}){0,49}$/) country?: string;
  @ApiPropertyOptional({ description: 'Platform: web, android, ios…' }) @apply(...s(50)) platform?: string;
  @ApiPropertyOptional({ description: 'Device model contains (events property device_model)' }) @apply(...s()) device?: string;
  @ApiPropertyOptional({ description: 'Operating system, exact' }) @apply(...s(50)) os?: string;
  @ApiPropertyOptional({ description: 'Browser name contains (Chrome, Safari…)' }) @apply(...s(50)) browser?: string;
  @ApiPropertyOptional({ description: 'Visited URL / screen contains' }) @apply(...s(500)) url?: string;
  @ApiPropertyOptional({ description: 'Session has an event with this name' }) @apply(...s()) event?: string;
  @ApiPropertyOptional({ enum: bool, description: 'Only sessions with (true) or without (false) errors' }) @IsOptional() @IsIn(bool) hasError?: 'true' | 'false';
  @ApiPropertyOptional({ description: 'An $error of the session has a message containing this text' }) @apply(...s()) errorText?: string;
  @ApiPropertyOptional({ description: 'User identifier, exact' }) @apply(...s()) distinctId?: string;
  @ApiPropertyOptional({ description: 'App version, exact' }) @apply(...s(100)) appVersion?: string;
  @ApiPropertyOptional({ description: 'Flag value received: "key=value" (variant, or true/false)' }) @IsOptional() @Matches(/^[^=]{1,100}=.{1,100}$/) flag?: string;
  @ApiPropertyOptional({ description: 'Clicked this CSS selector (exact, as captured)' }) @apply(...s(500)) clickedSelector?: string;
  @ApiPropertyOptional({ enum: bool, description: 'Had a rage click' }) @IsOptional() @IsIn(bool) rageClick?: 'true' | 'false';
  @ApiPropertyOptional({ enum: bool, description: 'Had a click followed by an error' }) @IsOptional() @IsIn(bool) errorClick?: 'true' | 'false';
  @ApiPropertyOptional({ enum: bool }) @IsOptional() @IsIn(bool) hasReplay?: 'true' | 'false';
  @ApiPropertyOptional({ enum: bool, description: 'Visits happening now (true): their recording was still arriving in the last two minutes' }) @IsOptional() @IsIn(bool) live?: 'true' | 'false';
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: 'prod' | 'dev';
  @ApiPropertyOptional({ enum: bool, description: 'Frustration score at least FRUSTRATED_MIN_SCORE (true) or below it (false)' }) @IsOptional() @IsIn(bool) frustrated?: 'true' | 'false';
  @ApiPropertyOptional({ enum: bool, description: 'Sessions the current user has (true) or has not (false) opened. Users only.' }) @IsOptional() @IsIn(bool) viewed?: 'true' | 'false';
  @ApiPropertyOptional({ description: 'Only the sessions of this collection playlist' }) @IsOptional() @IsUUID() playlist?: string;
  @ApiPropertyOptional({ description: 'Sessions of people in at least one of these cohorts: comma-separated ids (at most 20)' }) @IsOptional() @Matches(COHORT_IDS, { message: '$property takes at most 20 cohort ids, separated by commas' }) cohortIds?: string;
  @ApiPropertyOptional({ description: 'Leaves out the sessions of people in any of these cohorts: comma-separated ids (at most 20)' }) @IsOptional() @Matches(COHORT_IDS, { message: '$property takes at most 20 cohort ids, separated by commas' }) excludeCohortIds?: string;
  @ApiPropertyOptional({ enum: SORTS, default: 'startedAt' }) @IsOptional() @IsIn(SORTS) sort?: (typeof SORTS)[number];
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' }) @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
  @ApiPropertyOptional({ default: 50, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @ApiPropertyOptional({ description: 'nextCursor of the previous page (valid for the same sort and order)' }) @IsOptional() @IsString() @Length(1, 500) cursor?: string;
}

export class CreatePlaylistDto {
  @ApiProperty() @IsString() @Length(1, 100) name!: string;
  @ApiProperty({ enum: PLAYLIST_KINDS }) @IsIn(PLAYLIST_KINDS) kind!: PlaylistKind;
  @ApiPropertyOptional({ description: 'Session list query params (filters playlists)' }) @IsOptional() @IsObject() filters?: Record<string, unknown>;
}

export class UpdatePlaylistDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ description: 'Replaces the saved filters (filters playlists only)' }) @IsOptional() @IsObject() filters?: Record<string, unknown>;
}

export class PlaylistItemDto {
  @ApiProperty() @IsString() @Length(1, 200) sessionId!: string;
}

export class PlaylistsQuery {
  @ApiPropertyOptional({ description: 'Adds `contains` (is this session in each collection)' }) @IsOptional() @IsString() @Length(1, 200) sessionId?: string;
}

export class CommentDto {
  // No @Type(() => Number): a JSON body already carries a number, and coercion would turn `true` into 1.
  @ApiProperty({ description: 'Offset from the replay origin, ms' }) @IsInt() @Min(0) @Max(2147483647) offsetMs!: number;
  @ApiProperty() @IsString() @Length(1, 2000) text!: string;
}
