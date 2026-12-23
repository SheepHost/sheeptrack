import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf, ValidateNested } from 'class-validator';
import { PropFilterDto, StepDto } from '../analytics/dto.js';

export class GoalDto {
  @ApiProperty({ enum: ['event', 'funnel', 'revenue'], description: 'revenue: money spent per exposed person, read with the revenue setting of the project' }) @IsIn(['event', 'funnel', 'revenue']) kind: 'event' | 'funnel' | 'revenue';
  @ApiPropertyOptional({ description: 'kind=event: goal event name' }) @ValidateIf((g: GoalDto) => g.kind === 'event') @IsString() @Length(1, 200) event?: string;
  @ApiPropertyOptional({ type: [PropFilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PropFilterDto) properties?: PropFilterDto[];
  @ApiPropertyOptional({ type: [StepDto], description: 'kind=funnel: 2..10 steps, counted after the exposure' }) @ValidateIf((g: GoalDto) => g.kind === 'funnel') @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => StepDto) steps?: StepDto[];
  @ApiPropertyOptional({ description: 'Conversion window after exposure, seconds (default: until the end of the experiment)' }) @IsOptional() @IsInt() @Min(1) @Max(90 * 86_400) windowSeconds?: number;
  @ApiPropertyOptional({ example: 'EUR', description: 'kind=revenue: the currency compared. Required when the project reads the currency from a property; amounts in other currencies are left out' }) @IsOptional() @IsIn(Intl.supportedValuesOf('currency'), { message: 'currency must be an ISO 4217 code such as EUR' }) currency?: string;
}

export class ExperimentFieldsDto {
  @ApiPropertyOptional({ description: 'Hypothesis / notes' }) @IsOptional() @IsString() @Length(0, 2000) hypothesis?: string;
  @ApiPropertyOptional({ default: 0.05, description: 'Significance threshold' }) @IsOptional() @IsNumber() @Min(0.001) @Max(0.2) alpha?: number;
  @ApiPropertyOptional({ default: 0.1, description: 'Minimum detectable effect (relative) used for the sample size' }) @IsOptional() @IsNumber() @Min(0.001) @Max(10) mde?: number;
  @ApiPropertyOptional({ description: 'Planned duration in days' }) @IsOptional() @IsInt() @Min(1) @Max(365) durationDays?: number;
}

export class EstimateExperimentDto {
  @ApiProperty({ description: 'Multivariate feature flag the experiment would use' }) @IsUUID() flagId: string;
  @ApiProperty({ type: GoalDto, description: 'Conversion goal: an event or a funnel' }) @IsDefined() @ValidateNested() @Type(() => GoalDto) goal: GoalDto;
  @ApiPropertyOptional({ default: 0.1 }) @IsOptional() @IsNumber() @Min(0.001) @Max(10) mde?: number;
  @ApiPropertyOptional({ default: 0.05 }) @IsOptional() @IsNumber() @Min(0.001) @Max(0.2) alpha?: number;
  @ApiPropertyOptional({ description: 'Current conversion rate (0..1) typed by hand, used instead of the measured one' }) @IsOptional() @IsNumber() @Min(0.00001) @Max(0.99999) baseline?: number;
}

export class CreateExperimentDto extends ExperimentFieldsDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
  @ApiProperty({ description: 'Multivariate feature flag (>= 2 variants)' }) @IsUUID() flagId: string;
  @ApiProperty({ type: GoalDto }) @IsDefined() @ValidateNested() @Type(() => GoalDto) goal: GoalDto;
}

export class UpdateExperimentDto extends ExperimentFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ type: GoalDto }) @IsOptional() @ValidateNested() @Type(() => GoalDto) goal?: GoalDto;
}

export class StopExperimentDto {
  @ApiPropertyOptional({ description: 'Winning variant key: the flag is switched to it (100 %)' }) @IsOptional() @IsString() @Length(1, 100) winner?: string;
  @ApiPropertyOptional({ default: true, description: 'Switch the flag to the winner' }) @IsOptional() @IsBoolean() ship?: boolean;
}
