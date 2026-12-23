import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, Length, Matches, ValidateIf } from 'class-validator';
import { LEGAL_LANGUAGES, type LegalLanguage } from './legal-documents.js';

const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class LegalQuery {
  @ApiPropertyOptional({ enum: LEGAL_LANGUAGES, default: 'fr' }) @IsOptional() @IsIn(LEGAL_LANGUAGES) lang?: LegalLanguage;
}

export class AcceptDpaDto {
  @ApiProperty({ enum: LEGAL_LANGUAGES, description: 'Language of the text that was read and accepted' }) @IsIn(LEGAL_LANGUAGES) language: LegalLanguage;
  @ApiProperty({ description: 'SHA-256 of the text shown to the signatory: refused when the published text is another one' }) @Matches(/^[0-9a-f]{64}$/) sha256: string;
  @ApiProperty({ nullable: true, format: 'uuid', description: 'Last acceptance the signatory saw (null: none), so that a double submission records one acceptance' })
  @ValidateIf((o: AcceptDpaDto) => o.previousId !== null) @IsUUID() previousId: string | null;
  @ApiProperty({ description: 'Legal name of the customer' }) @Trim() @IsString() @Length(1, 200) legalName: string;
  @ApiProperty() @Trim() @IsString() @Length(1, 500) address: string;
  @ApiPropertyOptional() @IsOptional() @Trim() @IsString() @Length(0, 100) registrationNumber?: string;
  @ApiProperty({ description: 'ISO 3166-1 alpha-2 code' }) @Matches(/^[A-Z]{2}$/) country: string;
  @ApiProperty() @Trim() @IsString() @Length(1, 200) signatoryName: string;
  @ApiProperty({ description: 'Position of the signatory' }) @Trim() @IsString() @Length(1, 200) signatoryTitle: string;
  @ApiProperty({ description: 'The signatory declares that they may bind the customer' }) @Equals(true) authorized: boolean;
}

export class LegalSettingsDto {
  @ApiPropertyOptional({ description: 'Offer the data processing agreement to the organizations' }) @ValidateIf((o: LegalSettingsDto) => o.dpaEnabled !== undefined) @IsBoolean() dpaEnabled?: boolean;
  @ApiPropertyOptional({ nullable: true, format: 'date', description: 'Date announced to the owners who have not accepted yet (nothing is blocked after it); null = none' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) deadline?: string | null;
}
