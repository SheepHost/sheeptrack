import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { MinRole, Tenant, Capability } from '@sheeptrack/server/auth/decorators.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { S3ExportService } from './s3-export.service.js';

export class S3ExportDto {
  @ApiPropertyOptional({ description: 'https endpoint of an S3-compatible store; empty = Amazon S3' }) @IsOptional() @IsString() @Length(0, 300) endpoint?: string;
  @ApiProperty() @IsString() @Length(1, 32) region: string;
  @ApiProperty() @IsString() @Length(3, 63) bucket: string;
  @ApiPropertyOptional({ description: 'Key prefix inside the bucket' }) @IsOptional() @IsString() @Length(0, 200) prefix?: string;
  @ApiPropertyOptional({ description: 'Required the first time; empty keeps the stored key. Sent together with the secret.' }) @IsOptional() @IsString() @Length(0, 128) accessKeyId?: string;
  @ApiPropertyOptional({ description: 'Never returned by the API' }) @IsOptional() @IsString() @Length(0, 256) secretAccessKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() includeSessions?: boolean;
  @ApiPropertyOptional({ description: 'false pauses the export; it resumes from where it stopped' }) @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ description: 'Days of history to export when the destination is new (0 = from today)' }) @IsOptional() @IsInt() @Min(0) @Max(395) backfillDays?: number;
}

/**
 * Organization > Export: where the daily event files go. Reading and removing the settings stay open to an organization that lost the module;
 * changing them, testing and running need it. The secret key is stored encrypted and never sent back (only the last 4 characters of the key id).
 */
@ApiTags('organizations')
@Capability('manage_organization') @Capability('export_data') // sends every event of the organization out
@Controller('api/v1/organizations/:orgId/s3-export')
export class S3ExportController {
  constructor(private readonly svc: S3ExportService) {}

  @MinRole('admin')
  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Param('orgId') orgId: string) { return this.svc.view(orgId); }

  @MinRole('admin')
  @RequireModule('s3_export')
  @Put()
  save(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: S3ExportDto) { return this.svc.save(orgId, t.principal, dto); }

  @MinRole('admin')
  @Delete()
  @HttpCode(200)
  remove(@Tenant() t: TenantStore, @Param('orgId') orgId: string) { return this.svc.remove(orgId, t.principal); }

  /** Tries the settings in the body (the stored secret when none is sent): a small object is written to the bucket, then deleted. */
  @MinRole('admin')
  @RequireModule('s3_export')
  @Post('test')
  @HttpCode(200)
  test(@Param('orgId') orgId: string, @Body() dto: S3ExportDto) { return this.svc.test(orgId, dto); }

  /** Exports the closed days that are still missing, in the background; poll the settings for the progress. */
  @MinRole('admin')
  @RequireModule('s3_export')
  @Post('run')
  @HttpCode(202)
  run(@Param('orgId') orgId: string) { return this.svc.runNow(orgId); }
}
