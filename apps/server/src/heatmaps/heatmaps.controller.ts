import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { MinRole, Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { HeatmapsService } from './heatmaps.service.js';

class RangeDto {
  @ApiPropertyOptional({ description: 'Default: 30 days ago' }) @IsOptional() @IsDateString() dateFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() dateTo?: string;
}
class PatternDto extends RangeDto {
  @ApiProperty({ description: 'Path or screen glob: /pricing, /products/*' }) @IsString() @MaxLength(300) urlPattern: string;
}
class SnapshotDto {
  @ApiProperty({ description: 'Path or screen glob' }) @IsString() @MaxLength(300) urlPattern: string;
}
class FrustrationDto extends RangeDto {
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
class AggregateDto {
  @ApiProperty({ example: '2026-10-20', description: 'Project-local day to (re)build' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) day: string;
}

@ApiTags('heatmaps')
@Controller('api/v1/projects/:projectId/heatmaps')
export class HeatmapsController {
  constructor(private readonly svc: HeatmapsService) {}

  /** Pages with aggregated data. */
  @Get('pages') pages(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: RangeDto) { return this.svc.pages(t.orgId!, pid, q); }

  /** Click bins on a 500 x 500 grid normalized to the document size: { grid, total, points: [{x, y, count}] }. */
  @Get('clicks') clicks(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: PatternDto) { return this.svc.clicks(t.orgId!, pid, q.urlPattern, q); }

  /** Scroll depth: { total, depth: [{pct, reached, share}] }. */
  @Get('scroll') scroll(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: PatternDto) { return this.svc.scroll(t.orgId!, pid, q.urlPattern, q); }

  /** Rage / dead / error clicks per page: [{path, rageClicks, deadClicks, errorClicks, sessions, selectors}]. */
  @Get('frustration') frustration(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: FrustrationDto) { return this.svc.frustration(t.orgId!, pid, q, q.limit ?? 50); }

  /** Latest replay snapshot of a page: { sessionId, seq, url, pageViewAt } (full snapshot chunk to render under the heatmap). */
  @Get('snapshot') snapshot(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: SnapshotDto) { return this.svc.snapshot(t.orgId!, pid, q.urlPattern); }

  /** Rebuilds one day now (the daily job does it every night). */
  @MinRole('admin') @Post('aggregate') @HttpCode(200)
  async aggregate(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: AggregateDto) { return { bins: await this.svc.aggregateDay(t.orgId!, pid, d.day) }; }
}
