import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsObject, IsOptional, IsString, Length, ValidateNested } from 'class-validator';
import { QUERY_TYPES, type QueryType } from '../analytics/analytics.service.js';
import { DateRangeQueryDto } from '../analytics/dto.js';

const WIDGET_TYPES = Object.keys(QUERY_TYPES) as QueryType[];

export class WidgetDto {
  @ApiPropertyOptional({ description: 'Generated when absent' }) @IsOptional() @IsString() @Length(1, 64) id?: string;
  @ApiProperty() @IsString() @Length(1, 200) title: string;
  @ApiProperty({ enum: WIDGET_TYPES, description: 'Saved query: analysis type + its parameters' }) @IsIn(WIDGET_TYPES) type: QueryType;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Body of POST /analytics/<type>' }) @IsObject() params: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Grid position { x, y, w, h }' }) @IsOptional() @IsObject() layout?: Record<string, unknown>;
}

export class CreateDashboardDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
  @ApiPropertyOptional({ type: [WidgetDto] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => WidgetDto) widgets?: WidgetDto[];
}
export class UpdateDashboardDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ type: [WidgetDto] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => WidgetDto) widgets?: WidgetDto[];
  @ApiPropertyOptional({ format: 'date-time', description: '`updatedAt` of the dashboard this change was made from. When given and the dashboard changed since, nothing is saved and the answer is 409 `dashboard_changed`. Without it the change always applies' }) @IsOptional() @IsDateString({ strict: true }) updatedAt?: string;
}

export class AnnotationDto {
  @ApiProperty({ format: 'date-time' }) @IsDateString({ strict: true }) ts: string;
  @ApiProperty() @IsString() @Length(1, 500) text: string;
}
export class UpdateAnnotationDto {
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) ts?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 500) text?: string;
}
export class AnnotationsQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: 'Value of the X-Next-Cursor header of the previous page (opaque; 400 when it is not one). Same dateFrom and dateTo as that page' }) @IsOptional() @IsString() @Length(1, 300) cursor?: string;
}
