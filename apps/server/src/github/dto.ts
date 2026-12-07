import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { REPO_RE } from './github.client.js';

export class GithubSettingsDto {
  @ApiProperty({ example: 'acme/shop', description: 'owner/repo' })
  @IsString() @Matches(REPO_RE, { message: 'repo must look like owner/repo' }) repo: string;
  @ApiPropertyOptional({ description: 'Fine-grained token (Issues: read and write, Contents: read). Required on the first connection; omitted = keep the saved one.' })
  @IsOptional() @IsString() @Length(8, 255) @Matches(/^\S+$/, { message: 'token must not contain spaces' }) token?: string;
  @ApiPropertyOptional({ description: 'Folder of the sources in the repo (web/), put before each stack path' })
  @IsOptional() @IsString() @Length(0, 200) @Matches(/^[^\s?#]*$/, { message: 'sourceRoot must be a path' }) sourceRoot?: string;
  @ApiPropertyOptional({ description: 'Prefix of the release tags (v for v1.4.0)' })
  @IsOptional() @IsString() @Length(0, 50) @Matches(/^[^\s?#]*$/, { message: 'tagPrefix must not contain spaces' }) tagPrefix?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoIssues?: boolean;
  @ApiPropertyOptional({ description: 'Occurrences before an issue is opened automatically' }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000) autoThreshold?: number;
}
