import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { registerDecorator, ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { PropFilterDto } from '../analytics/dto.js';
import { PROP_OPS, propFilterError, type PropOp } from '../analytics/sql/common.js';

/** A person rule filters like a property filter: it needs the operand its operator needs (none for set / not_set, a finite number to compare). */
const IsPersonRuleValue = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isPersonRuleValue', target: target.constructor, propertyName,
    validator: {
      validate: (_v: unknown, args) => { const r = args?.object as CohortRuleDto; return r.type !== 'person' || propFilterError({ op: String(r.op), value: r.value }) === null; },
      defaultMessage: (args) => { const r = args?.object as CohortRuleDto; return propFilterError({ op: String(r.op), value: r.value }) ?? 'invalid value'; },
    },
  });

export class CohortRuleDto {
  @ApiProperty({ enum: ['person', 'event'], description: 'person: filter on person traits; event: "did event X N times in Y days"' }) @IsIn(['person', 'event']) type: 'person' | 'event';
  // person rule
  @ApiPropertyOptional({ description: 'person: trait name' }) @ValidateIf((r: CohortRuleDto) => r.type === 'person') @IsString() @Length(1, 200) key?: string;
  @ApiPropertyOptional({ enum: PROP_OPS }) @ValidateIf((r: CohortRuleDto) => r.type === 'person') @IsIn(PROP_OPS) op?: PropOp;
  @ApiPropertyOptional({ description: 'person: operand of the operator (not needed for set / not_set)' }) @IsPersonRuleValue() value?: unknown;
  // event rule
  @ApiPropertyOptional({ description: 'event: event name' }) @ValidateIf((r: CohortRuleDto) => r.type === 'event') @IsString() @Length(1, 200) event?: string;
  @ApiPropertyOptional({ enum: ['gte', 'gt', 'eq', 'lte', 'lt'], default: 'gte' }) @IsOptional() @IsIn(['gte', 'gt', 'eq', 'lte', 'lt']) countOp?: 'gte' | 'gt' | 'eq' | 'lte' | 'lt';
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000) count?: number;
  @ApiPropertyOptional({ description: 'event: look-back window in days' }) @ValidateIf((r: CohortRuleDto) => r.type === 'event') @IsInt() @Min(1) @Max(400) days?: number;
  @ApiPropertyOptional({ type: [PropFilterDto], description: 'event: property filters on the counted events' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
}

export class CohortDefinitionDto {
  @ApiProperty({ enum: ['all', 'any'] }) @IsIn(['all', 'any']) match: 'all' | 'any';
  @ApiProperty({ type: [CohortRuleDto] }) @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => CohortRuleDto) rules: CohortRuleDto[];
}

export class CreateCohortDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
  @ApiProperty({ enum: ['dynamic', 'static'] }) @IsIn(['dynamic', 'static']) kind: 'dynamic' | 'static';
  @ApiPropertyOptional({ type: CohortDefinitionDto, description: 'Required for dynamic cohorts' }) @ValidateIf((c: CreateCohortDto) => c.kind === 'dynamic') @ValidateNested() @Type(() => CohortDefinitionDto) definition?: CohortDefinitionDto;
  @ApiPropertyOptional({ type: [String], description: 'Static cohorts: initial member ids' }) @IsOptional() @IsArray() @ArrayMaxSize(100_000) @IsString({ each: true }) @MaxLength(300, { each: true }) distinctIds?: string[];
}

export class UpdateCohortDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ type: CohortDefinitionDto }) @IsOptional() @ValidateNested() @Type(() => CohortDefinitionDto) definition?: CohortDefinitionDto;
}

export class SetMembersDto {
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(100_000) @IsString({ each: true }) @MaxLength(300, { each: true }) distinctIds?: string[];
  @ApiPropertyOptional({ description: 'CSV / one id per line (an optional distinct_id header is ignored)' }) @IsOptional() @IsString() @MaxLength(10_000_000) csv?: string;
}

export class MembersQueryDto {
  @ApiPropertyOptional({ default: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2_147_483_647) offset?: number;
}
