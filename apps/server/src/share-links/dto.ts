import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min, ValidateIf } from 'class-validator';

/** Bounds of a share-link password: short enough for the argon2 cost to stay small, long enough to resist the per-link attempt limit. */
export const SHARE_PASSWORD_MIN = 8;
export const SHARE_PASSWORD_MAX = 128;

export class CreateShareLinkDto {
  @ApiProperty({ enum: ['replay', 'project'], description: '"replay": one session; "project": every session of the project (read-only)' })
  @IsIn(['replay', 'project']) targetKind: 'replay' | 'project';
  @ApiPropertyOptional({ description: 'Session id (required for "replay")' })
  @ValidateIf((o: CreateShareLinkDto) => o.targetKind === 'replay') @IsString() @Length(1, 200) targetId?: string;
  @ApiPropertyOptional({ default: 7, maximum: 90 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) expiresInDays?: number;
  @ApiPropertyOptional({ minLength: SHARE_PASSWORD_MIN, maxLength: SHARE_PASSWORD_MAX, description: 'Optional password asked before anything of the link is shown. Stored hashed, never returned.' })
  @IsOptional() @IsString() @Length(SHARE_PASSWORD_MIN, SHARE_PASSWORD_MAX) password?: string;
}

export class UnlockShareLinkDto {
  @ApiProperty({ maxLength: SHARE_PASSWORD_MAX }) @IsString() @Length(1, SHARE_PASSWORD_MAX) password: string;
}
