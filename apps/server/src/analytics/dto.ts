import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { registerDecorator, ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

import { PROP_OPS, UNITS, propFilterError, type PropOp, type Unit } from './sql/common.js';
import { isCurrencyCode, type RevenueSpec } from './sql/revenue.js';
import { MATHS, type MathKind } from './sql/trends.js';

/** The operand must suit the operator of its filter (see propFilterError): required except for set / not_set, a finite number for comparisons. */
const IsPropFilterValue = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isPropFilterValue', target: target.constructor, propertyName,
    validator: {
      validate: (_v: unknown, args) => propFilterError(args?.object as { op: string; value?: unknown }) === null,
      defaultMessage: (args) => propFilterError(args?.object as { op: string; value?: unknown }) ?? 'invalid value',
    },
  });

export class PropFilterDto {
  @ApiProperty({ description: 'Event property name' }) @IsString() @Length(1, 200) key: string;
  @ApiProperty({ enum: PROP_OPS }) @IsIn(PROP_OPS) op: PropOp;
  @ApiPropertyOptional({ description: 'Operand (string, number, boolean, or a list for "in"); required except for "set" / "not_set"; a finite number for gt / gte / lt / lte' }) @IsPropFilterValue() value?: unknown;
}

/** Global filters, identical for every analysis. Period: dateFrom/dateTo, else the last `lastDays` days (default 30). */
export class FiltersDto {
  @ApiPropertyOptional({ description: 'Relative period ending now (1..400): calendar days of the project time zone, today included, from midnight. 1 = the last 24 hours', default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(400) lastDays?: number;
  @ApiPropertyOptional({ description: 'Relative period ending now, in hours (1..48), for ranges shorter than a day; ignored when lastDays or dateFrom is given' }) @IsOptional() @IsInt() @Min(1) @Max(48) lastHours?: number;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) dateFrom?: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Exclusive upper bound (default: now)' }) @IsOptional() @IsDateString({ strict: true }) dateTo?: string;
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
  @ApiPropertyOptional({ enum: MATHS, default: 'total' }) @IsOptional() @IsIn(MATHS) math?: MathKind;
  @ApiPropertyOptional({ description: 'Numeric property for sum / avg / min / max / percentiles' }) @IsOptional() @IsString() @Length(1, 200) property?: string;
  @ApiPropertyOptional({ type: [PropFilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) label?: string;
}
export class TrendsQueryDto extends WithFilters {
  @ApiProperty({ enum: UNITS }) @IsIn(UNITS) interval: Unit;
  @ApiProperty({ type: [SeriesDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => SeriesDto) series: SeriesDto[];
  @ApiPropertyOptional({ type: BreakdownDto }) @IsOptional() @ValidateNested() @Type(() => BreakdownDto) breakdown?: BreakdownDto;
  @ApiPropertyOptional({ description: 'Also return the previous period of the same length' }) @IsOptional() @IsBoolean() compare?: boolean;
  @ApiPropertyOptional({ example: 'A/B', description: 'Arithmetic between series ids (+ - * / and parentheses); ignored with a breakdown' }) @IsOptional() @Matches(/^[A-Z0-9+\-*/(). ]{1,100}$/) formula?: string;
  @ApiPropertyOptional({ enum: ['line', 'area', 'bar'], default: 'line', description: 'How a dashboard draws this query when it is saved as a widget; the result is the same' }) @IsOptional() @IsIn(['line', 'area', 'bar']) chart?: 'line' | 'area' | 'bar';
}

// ---------- funnels ----------
export class StepDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) event: string;
  @ApiPropertyOptional({ type: [PropFilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional({ description: 'Users may skip this step (not first / last). In strict order it never changes who reaches the required steps, and it counts as done only when done after the previous step and before the next required one, inside the window' }) @IsOptional() @IsBoolean() optional?: boolean;
}
export class FunnelQueryDto extends WithFilters {
  @ApiProperty({ type: [StepDto] }) @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps: StepDto[];
  @ApiPropertyOptional({ description: 'Conversion window from the first step, seconds. First steps must fall inside the period; the later steps may happen after its end, within the window (never past now)', default: 1209600 }) @IsOptional() @IsInt() @Min(1) @Max(90 * 86400) windowSeconds?: number;
  @ApiPropertyOptional({ enum: ['strict', 'loose'], description: 'strict: steps in the given order; loose: all steps, any order (users need a first-step event in the period)' }) @IsOptional() @IsIn(['strict', 'loose']) order?: 'strict' | 'loose';
  @ApiPropertyOptional({ type: BreakdownDto, description: 'Breakdown by the property of the first step event' }) @IsOptional() @ValidateNested() @Type(() => BreakdownDto) breakdown?: BreakdownDto;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() compare?: boolean;
}
export class FunnelDropErrorsQueryDto extends FunnelQueryDto {
  @ApiProperty({ description: '1-based step users did not reach (2..n)' }) @IsInt() @Min(2) @Max(10) step: number;
  @ApiPropertyOptional({ description: 'With a breakdown: only the users of this breakdown value (the group shown in the funnel result)' }) @IsOptional() @IsString() @MaxLength(500) breakdownValue?: string;
}
export class FunnelDroppedQueryDto extends FunnelDropErrorsQueryDto {
  @ApiPropertyOptional({ default: 100 }) @IsOptional() @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({ default: 0, maximum: 100000 }) @IsOptional() @IsInt() @Min(0) @Max(100_000) offset?: number;
}
export class CorrelationQueryDto extends WithFilters {
  @ApiProperty({ type: [StepDto] }) @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps: StepDto[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(90 * 86400) windowSeconds?: number;
  @ApiPropertyOptional({ default: 5, maximum: 1000000 }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000) minUsers?: number;
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(200) limit?: number;
}

// ---------- retention, paths, lifecycle, stickiness ----------
export class RetentionQueryDto extends WithFilters {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) startEvent: string;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) returnEvent: string;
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
  @ApiPropertyOptional({ type: [String], description: 'Page events (default $pageview and $screen)' }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(200, { each: true }) events?: string[];
}
export class LifecycleQueryDto extends WithFilters {
  @ApiProperty({ enum: ['day', 'week'] }) @IsIn(['day', 'week']) interval: 'day' | 'week';
  @ApiPropertyOptional({ description: 'Activity = this event (default: any event)' }) @IsOptional() @IsString() @MaxLength(200) event?: string;
}
export class StickinessQueryDto extends LifecycleQueryDto {}

// ---------- acquisition ----------
export class AttributionQueryDto extends WithFilters {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200) conversionEvent: string;
  @ApiProperty({ enum: ['source', 'medium', 'campaign', 'source_medium_campaign'] }) @IsIn(['source', 'medium', 'campaign', 'source_medium_campaign']) dimension: 'source' | 'medium' | 'campaign' | 'source_medium_campaign';
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @IsInt() @Min(1) @Max(365) lookbackDays?: number;
}
export class WebQueryDto extends WithFilters {
  @ApiPropertyOptional({ enum: UNITS, default: 'day' }) @IsOptional() @IsIn(UNITS) interval?: Unit;
}

// ---------- revenue ----------
/** Exactly one of `currency` and `currencyProperty`, and a code that exists. */
const IsCurrencyChoice = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isCurrencyChoice', target: target.constructor, propertyName,
    validator: {
      validate: (_v: unknown, args) => {
        const { currency, currencyProperty } = args!.object as RevenueSpec;
        return currencyProperty === undefined ? isCurrencyCode(currency) : currency === undefined;
      },
      defaultMessage: () => 'give either currency (an ISO 4217 code such as EUR) or currencyProperty, not both',
    },
  });
/** Which event is a purchase, where its amount is, and in which currency. */
export class RevenueSettingDto implements RevenueSpec {
  @ApiProperty({ example: 'purchase', description: 'Event sent for each purchase' }) @IsString() @IsNotEmpty() @MaxLength(200) event: string;
  @ApiProperty({ example: 'amount', description: 'Property of that event holding the amount: a number, or a string that is one ("19.90"). Anything else is ignored; a negative amount is a refund' }) @IsString() @Length(1, 200) amountProperty: string;
  @ApiPropertyOptional({ example: 'EUR', description: 'ISO 4217 code of every amount. Give this or currencyProperty' }) @IsCurrencyChoice() currency?: string;
  @ApiPropertyOptional({ example: 'currency', description: 'Property of the event holding the ISO 4217 code. Amounts of different currencies are never added together' }) @IsOptional() @IsString() @Length(1, 200) currencyProperty?: string;
}
export class RevenueQueryDto extends WithFilters {}
export class RevenueSuggestionsQueryDto {
  @ApiPropertyOptional({ description: 'Also list the properties of this event that can hold the amount or the currency' }) @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) event?: string;
}

/** Optional period of a query-string endpoint; each endpoint picks its own default window. */
export class DateRangeQueryDto {
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) dateFrom?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) dateTo?: string;
}

// ---------- events list (query string) ----------
export class EventsListQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) appVersion?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional({ description: 'Unified person id' }) @IsOptional() @IsString() @MaxLength(300) distinctId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) sessionId?: string;
  @ApiPropertyOptional({ description: 'JSON array of {key, op, value}' }) @IsOptional() @IsString() @MaxLength(4000) properties?: string;
  @ApiPropertyOptional({ description: 'Comma-separated cohort ids: keep users in at least one of them' }) @IsOptional() @IsString() @MaxLength(1000) cohortIds?: string;
  @ApiPropertyOptional({ description: 'Comma-separated cohort ids: drop users in any of them' }) @IsOptional() @IsString() @MaxLength(1000) excludeCohortIds?: string;
  @ApiPropertyOptional({ description: 'nextCursor of the previous page' }) @IsOptional() @IsString() @MaxLength(300) cursor?: string;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
/** Default period: last 7 days. */
export class EventMetaQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: 'Substring search (names)' }) @IsOptional() @IsString() @MaxLength(200) q?: string;
  @ApiPropertyOptional({ description: 'Restrict to one event name (keys / values)' }) @IsOptional() @IsString() @MaxLength(200) event?: string;
  @ApiPropertyOptional({ description: 'Property key (values)' }) @IsOptional() @IsString() @MaxLength(200) key?: string;
}
export class LiveQueryDto {
  @ApiPropertyOptional({ enum: ['prod', 'dev'] }) @IsOptional() @IsIn(['prod', 'dev']) environment?: string;
}
