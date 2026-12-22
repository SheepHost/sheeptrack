import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

export const LANGUAGES = ['fr', 'en'] as const;

export class SignupDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
  @ApiProperty({ minLength: 10 }) @IsString() @Length(10, 256) password: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 100) organizationName?: string;
  @ApiPropertyOptional({ enum: LANGUAGES, description: 'Language of the page: the confirmation e-mail is written in it' }) @IsOptional() @IsIn(LANGUAGES) language?: 'fr' | 'en';
}

export class LoginDto {
  @ApiProperty() @IsString() @MaxLength(254) email: string;
  @ApiProperty() @IsString() @MaxLength(256) password: string;
  @ApiPropertyOptional({ description: 'Required when TOTP is enabled: the 6-digit code or a backup code' }) @IsOptional() @IsString() @MaxLength(16) totp?: string;
}

export class TotpCodeDto {
  @ApiProperty() @IsString() @Length(6, 16) code: string;
}

export class ChangePasswordDto {
  @ApiProperty() @IsString() @MaxLength(256) currentPassword: string;
  @ApiProperty({ minLength: 10 }) @IsString() @Length(10, 256) password: string;
}

export class DeleteAccountDto {
  @ApiPropertyOptional({ description: 'Current password; required when the account has one' }) @IsOptional() @IsString() @MaxLength(256) password?: string;
  @ApiPropertyOptional({ description: 'Current TOTP code; required when two-factor is on' }) @IsOptional() @IsString() @MaxLength(10) code?: string;
  @ApiPropertyOptional({ description: 'The account e-mail typed again; required when the account has no password (SSO only)' }) @IsOptional() @IsString() @MaxLength(254) email?: string;
  @ApiPropertyOptional({ description: 'Also schedule the deletion (with the usual grace period) of the organizations the user owns and is the only member of' }) @IsOptional() @IsBoolean() deleteOwnedOrganizations?: boolean;
}

export class SwitchOrgDto {
  @ApiProperty() @IsUUID() organizationId: string;
}

export class LanguageDto {
  @ApiProperty({ enum: LANGUAGES, description: 'Language of the e-mails this person receives from the product (alerts, ...)' }) @IsIn(LANGUAGES) language: 'fr' | 'en';
}

export class VerifyEmailDto {
  @ApiProperty() @IsString() @Length(20, 200) token: string;
}

export class EmailDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email: string;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @Length(20, 200) token: string;
  @ApiProperty({ minLength: 10 }) @IsString() @Length(10, 256) password: string;
}
