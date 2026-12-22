import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

const ISSUE_STATUSES = ['open', 'resolved', 'ignored', 'regressed'] as const;
const STATUS = ISSUE_STATUSES.join('|');

export class IssuesQuery {
  @ApiPropertyOptional({ description: `Comma-separated: ${ISSUE_STATUSES.join(', ')} (regressed: reopened by a newer version)` })
  @IsOptional() @Matches(new RegExp(`^(${STATUS})(,(${STATUS}))*$`)) status?: string;
  @ApiPropertyOptional({ description: 'Only issues seen on this app version / release' }) @IsOptional() @IsString() @Length(1, 100) version?: string;
  @ApiPropertyOptional({ description: 'Start of the period: only issues last seen at or after it' }) @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional({ description: 'End of the period: only issues first seen at or before it' }) @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @ApiPropertyOptional({ description: 'Substring of the title' }) @IsOptional() @IsString() @Length(1, 200) q?: string;
  @ApiPropertyOptional({ enum: ['lastSeen', 'firstSeen', 'count', 'people'], default: 'lastSeen', description: 'people: people affected over the period, most first' })
  @IsOptional() @IsIn(['lastSeen', 'firstSeen', 'count', 'people']) sort?: 'lastSeen' | 'firstSeen' | 'count' | 'people';
  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ description: 'Opaque `nextCursor` of the previous page (valid for the same `sort`); an invalid one is a 400' }) @IsOptional() @IsString() @Length(1, 200) cursor?: string;
}

export class IssueDetailQuery {
  @ApiPropertyOptional({ description: 'Start of the period the affected people and pages are counted over' }) @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional({ description: 'End of that period' }) @IsOptional() @IsISO8601({ strict: true }) to?: string;
  @ApiPropertyOptional({ description: 'Count only the occurrences of this app version / release' }) @IsOptional() @IsString() @Length(1, 100) version?: string;
  @ApiPropertyOptional({ default: 20, maximum: 100, description: 'Number of latest occurrences' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class UpdateIssueDto {
  @ApiProperty({ enum: ['open', 'resolved', 'ignored'] }) @IsIn(['open', 'resolved', 'ignored']) status: 'open' | 'resolved' | 'ignored';
  @ApiPropertyOptional({ description: 'With "resolved": version the fix ships in (default: latest version seen); only newer versions reopen the issue' })
  @IsOptional() @IsString() @Length(1, 100) resolvedVersion?: string;
}
