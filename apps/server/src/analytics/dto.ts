import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export const PROP_OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'in', 'set', 'not_set'] as const;
export const UNITS = ['hour', 'day', 'week'] as const;
export const MATHS = ['total', 'unique', 'sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'] as const;

export class PropFilterDto {
  @ApiProperty({ description: 'Event property name' }) @IsString() @Length(1, 200) key: string;
  @ApiProperty({ enum: PROP_OPS }) @IsIn(PROP_OPS) op: (typeof PROP_OPS)[number];
  @ApiPropertyOptional({ description: 'Operand (string, number, or array for "in")' }) @IsOptional() value?: unknown;
}

/** Global filters, identical for every analysis. Period: dateFrom/dateTo, else the last `lastDays` days (default 30). */
export class FiltersDto {
  @ApiPropertyOptional({ description: 'Relative period ending now (days, 1..400)', default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(400) lastDays?: number;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString() dateFrom?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Exclusive upper bound (default: now)' }) @IsOptional() @IsDateString() dateTo?: string;
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) appVersion?: string;
  @ApiPropertyOptional({ type: [PropFilterDto], description: 'All must match (AND)' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional({ type: [String], description: 'Keep users in at least one of these cohorts' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true }) cohortIds?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Drop users in any of these cohorts' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true }) excludeCohortIds?: string[];
}

class WithFilters {
  @ApiPropertyOptional({ type: FiltersDto }) @IsOptional() @ValidateNested() @Type(() => FiltersDto) filters?: FiltersDto;
}

export class BreakdownDto {
  @ApiProperty() @IsString() @Length(1, 200) property: string;
  @ApiPropertyOptional({ description: 'Top N values (default 10, max 50)' }) @IsOptional() @IsInt() @Min(1) @Max(50) limit?: number;
}

// ---------- trends ----------
export class SeriesDto {
  @ApiProperty({ description: 'Letter used by formulas: A, B, ...' }) @Matches(/^[A-Z]$/) id: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) event: string;
  @ApiPropertyOptional({ enum: MATHS, default: 'total' }) @IsOptional() @IsIn(MATHS) math?: (typeof MATHS)[number];
  @ApiPropertyOptional({ description: 'Numeric property for sum / avg / min / max / percentiles' }) @IsOptional() @IsString() @Length(1, 200) property?: string;
  @ApiPropertyOptional({ type: [PropFilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) label?: string;
}
export class TrendsQueryDto extends WithFilters {
  @ApiProperty({ enum: UNITS }) @IsIn(UNITS) interval: (typeof UNITS)[number];
  @ApiProperty({ type: [SeriesDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => SeriesDto) series: SeriesDto[];
  @ApiPropertyOptional({ type: BreakdownDto }) @IsOptional() @ValidateNested() @Type(() => BreakdownDto) breakdown?: BreakdownDto;
  @ApiPropertyOptional({ description: 'Also return the previous period of the same length' }) @IsOptional() @IsBoolean() compare?: boolean;
  @ApiPropertyOptional({ example: 'A/B', description: 'Arithmetic between series ids (+ - * / and parentheses); ignored with a breakdown' }) @IsOptional() @Matches(/^[A-Z0-9+\-*/(). ]{1,100}$/) formula?: string;
}

// ---------- funnels ----------
export class StepDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) event: string;
  @ApiPropertyOptional({ type: [PropFilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional({ description: 'Users may skip this step (not first / last)' }) @IsOptional() @IsBoolean() optional?: boolean;
}
export class FunnelQueryDto extends WithFilters {
  @ApiProperty({ type: [StepDto] }) @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps: StepDto[];
  @ApiPropertyOptional({ description: 'Conversion window from the first step, seconds', default: 1209600 }) @IsOptional() @IsInt() @Min(1) @Max(90 * 86400) windowSeconds?: number;
  @ApiPropertyOptional({ enum: ['strict', 'loose'], description: 'strict: steps in the given order; loose: all steps, any order' }) @IsOptional() @IsIn(['strict', 'loose']) order?: 'strict' | 'loose';
  @ApiPropertyOptional({ type: BreakdownDto, description: 'Breakdown by the property of the first step event' }) @IsOptional() @ValidateNested() @Type(() => BreakdownDto) breakdown?: BreakdownDto;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() compare?: boolean;
}
export class FunnelDroppedQueryDto extends FunnelQueryDto {
  @ApiProperty({ description: '1-based step users did not reach (2..n)' }) @IsInt() @Min(2) @Max(10) step: number;
  @ApiPropertyOptional({ default: 100 }) @IsOptional() @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() @Min(0) offset?: number;
}
export class CorrelationQueryDto extends WithFilters {
  @ApiProperty({ type: [StepDto] }) @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps: StepDto[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(90 * 86400) windowSeconds?: number;
  @ApiPropertyOptional({ default: 5 }) @IsOptional() @IsInt() @Min(1) minUsers?: number;
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(200) limit?: number;
}

// ---------- retention, paths, lifecycle, stickiness ----------
export class RetentionQueryDto extends WithFilters {
  @ApiProperty() @IsString() @IsNotEmpty() startEvent: string;
  @ApiProperty() @IsString() @IsNotEmpty() returnEvent: string;
  @ApiPropertyOptional({ type: [PropFilterDto], description: 'Filters on the starting event only' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) startProperties?: PropFilterDto[];
  @ApiProperty({ enum: ['day', 'week'] }) @IsIn(['day', 'week']) period: 'day' | 'week';
  @ApiPropertyOptional({ default: 8 }) @IsOptional() @IsInt() @Min(1) @Max(52) periods?: number;
}
export class PathsQueryDto extends WithFilters {
  @ApiPropertyOptional({ description: 'Glob, e.g. /pricing or /products/*' }) @IsOptional() @IsString() @MaxLength(300) startPath?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) endPath?: string;
  @ApiPropertyOptional({ default: 5 }) @IsOptional() @IsInt() @Min(2) @Max(10) steps?: number;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ type: [String], description: 'URL grouping patterns: "/products/*" merges /products/1, /products/2' }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(300, { each: true }) groupPatterns?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Page events (default $pageview and $screen)' }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) events?: string[];
}
export class LifecycleQueryDto extends WithFilters {
  @ApiProperty({ enum: ['day', 'week'] }) @IsIn(['day', 'week']) interval: 'day' | 'week';
  @ApiPropertyOptional({ description: 'Activity = this event (default: any event)' }) @IsOptional() @IsString() event?: string;
}
export class StickinessQueryDto extends LifecycleQueryDto {}

// ---------- acquisition ----------
export class AttributionQueryDto extends WithFilters {
  @ApiProperty() @IsString() @IsNotEmpty() conversionEvent: string;
  @ApiProperty({ enum: ['source', 'medium', 'campaign', 'source_medium_campaign'] }) @IsIn(['source', 'medium', 'campaign', 'source_medium_campaign']) dimension: 'source' | 'medium' | 'campaign' | 'source_medium_campaign';
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(365) lookbackDays?: number;
}
export class WebQueryDto extends WithFilters {
  @ApiPropertyOptional({ enum: UNITS, default: 'day' }) @IsOptional() @IsIn(UNITS) interval?: (typeof UNITS)[number];
}

// ---------- events list (query string) ----------
export class EventsListQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateTo?: string;
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) appVersion?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional({ description: 'Unified person id' }) @IsOptional() @IsString() @MaxLength(300) distinctId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) sessionId?: string;
  @ApiPropertyOptional({ description: 'JSON array of {key, op, value}' }) @IsOptional() @IsString() @MaxLength(4000) properties?: string;
  @ApiPropertyOptional({ description: 'Comma-separated cohort ids' }) @IsOptional() @IsString() @MaxLength(1000) cohortIds?: string;
  @ApiPropertyOptional({ description: 'nextCursor of the previous page' }) @IsOptional() @IsString() @MaxLength(300) cursor?: string;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
export class EventMetaQueryDto {
  @ApiPropertyOptional({ description: 'Default: last 7 days' }) @IsOptional() @IsDateString() dateFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateTo?: string;
  @ApiPropertyOptional({ description: 'Substring search (names)' }) @IsOptional() @IsString() @MaxLength(200) q?: string;
  @ApiPropertyOptional({ description: 'Restrict to one event name (keys / values)' }) @IsOptional() @IsString() @MaxLength(200) event?: string;
  @ApiPropertyOptional({ description: 'Property key (values)' }) @IsOptional() @IsString() @MaxLength(200) key?: string;
}
export class LiveQueryDto {
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string;
}
