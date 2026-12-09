import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class SsoConnectionDto {
  @ApiProperty({ example: 'https://id.example.com' }) @IsString() @MaxLength(300) issuer: string;
  @ApiProperty() @IsString() @Length(1, 300) clientId: string;
  @ApiPropertyOptional({ description: 'Required on creation; stored AES-256-GCM encrypted and never returned' }) @IsOptional() @IsString() @Length(1, 500) clientSecret?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class DomainDto {
  @ApiProperty({ example: 'acme.com' }) @IsString() @Matches(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i) domain: string;
}

export class DomainEnforceDto {
  @ApiProperty() @IsBoolean() ssoEnforced: boolean;
}
