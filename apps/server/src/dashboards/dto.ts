import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsObject, IsOptional, IsString, Length, MaxLength, ValidateNested } from 'class-validator';

export const WIDGET_TYPES = ['trends', 'funnel', 'retention', 'paths', 'lifecycle', 'stickiness', 'correlation', 'attribution', 'web'] as const;

export class WidgetDto {
  @ApiPropertyOptional({ description: 'Generated when absent' }) @IsOptional() @IsString() @Length(1, 64) id?: string;
  @ApiProperty() @IsString() @Length(1, 200) title: string;
  @ApiProperty({ enum: WIDGET_TYPES, description: 'Saved query: analysis type + its parameters' }) @IsIn(WIDGET_TYPES) type: (typeof WIDGET_TYPES)[number];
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
}

export class AnnotationDto {
  @ApiProperty({ format: 'date-time' }) @IsDateString() ts: string;
  @ApiProperty() @IsString() @Length(1, 500) text: string;
}
export class UpdateAnnotationDto {
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString() ts?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 500) text?: string;
}
export class AnnotationsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateTo?: string;
}
export type { MaxLength };
