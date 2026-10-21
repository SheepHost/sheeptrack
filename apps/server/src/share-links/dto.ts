import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min, ValidateIf } from 'class-validator';

export class CreateShareLinkDto {
  @ApiProperty({ enum: ['replay', 'project'], description: '"replay": one session; "project": every session of the project (read-only)' })
  @IsIn(['replay', 'project']) targetKind: 'replay' | 'project';
  @ApiPropertyOptional({ description: 'Session id (required for "replay")' })
  @ValidateIf((o: CreateShareLinkDto) => o.targetKind === 'replay') @IsString() @Length(1, 200) targetId?: string;
  @ApiPropertyOptional({ default: 7, maximum: 90 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) expiresInDays?: number;
}
