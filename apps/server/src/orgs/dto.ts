import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { LANGUAGES } from '../auth/dto.js';

export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export type RoleName = (typeof ROLES)[number];

export class CreateOrgDto {
  @ApiProperty() @IsString() @Length(1, 100) name: string;
}

export class UpdateOrgDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) name?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() settings?: Record<string, unknown>;
}

export class RoleDto {
  @ApiProperty({ enum: ROLES }) @IsIn(ROLES) role: RoleName;
}

export class InviteDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty({ enum: ROLES }) @IsIn(ROLES) role: RoleName;
}

export class AcceptInvitationDto {
  @ApiProperty() @IsString() @Length(20, 200) token: string;
  @ApiPropertyOptional({ description: 'Required when no account exists for the invited e-mail' }) @IsOptional() @IsString() @Length(10, 256) password?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) name?: string;
  @ApiPropertyOptional({ enum: LANGUAGES, description: 'Language of the page, kept for the e-mails of the new account' }) @IsOptional() @IsIn(LANGUAGES) language?: 'fr' | 'en';
}

export class AuditQueryDto {
  @ApiPropertyOptional({ default: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({ description: 'ISO date, returns entries strictly older (400 when it is not a real date). Prefer `cursor`: entries written in the same instant can straddle two pages' }) @IsOptional() @IsISO8601({ strict: true }) before?: string;
  @ApiPropertyOptional({ description: 'Value of the X-Next-Cursor header of the previous page (opaque; 400 when it is not one)' }) @IsOptional() @IsString() @Length(1, 300) cursor?: string;
}
