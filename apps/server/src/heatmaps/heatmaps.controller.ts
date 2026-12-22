import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { MinRole, Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { DateRangeQueryDto } from '../analytics/dto.js';
import { HEATMAP_DEVICES, type HeatmapDevice } from '../analytics/sql/events.js';
import { HeatmapsService } from './heatmaps.service.js';

// Heatmap periods default to the last 30 days (heatmaps.service).
const DEVICE = { enum: HEATMAP_DEVICES, description: 'Keep one layout: mobile = viewport under 768 px or a native app. Omitted: every device summed.' };
class PatternDto extends DateRangeQueryDto {
  @ApiProperty({ description: 'Path or screen glob: /pricing, /products/*' }) @IsString() @MaxLength(300) urlPattern: string;
  @ApiPropertyOptional(DEVICE) @IsOptional() @IsIn(HEATMAP_DEVICES) device?: HeatmapDevice;
}
class SnapshotDto {
  @ApiProperty({ description: 'Path or screen glob' }) @IsString() @MaxLength(300) urlPattern: string;
  @ApiPropertyOptional(DEVICE) @IsOptional() @IsIn(HEATMAP_DEVICES) device?: HeatmapDevice;
}
class FrustrationDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
class AggregateDto {
  @ApiProperty({ example: '2026-10-20', description: 'Project-local day to (re)build' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) day: string;
}

@ApiTags('heatmaps')
@Resource('analytics')
@Controller('api/v1/projects/:projectId/heatmaps')
export class HeatmapsController {
  constructor(private readonly svc: HeatmapsService) {}

  /** Pages with aggregated data. */
  @NoCapability()
  @Get('pages') pages(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: DateRangeQueryDto) { return this.svc.pages(t.orgId!, pid, q); }

  /** Click bins on a 500 x 500 grid normalized to the document size: { grid, total, devices: {desktop, mobile}, points: [{x, y, count}] }. */
  @NoCapability()
  @Get('clicks') clicks(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: PatternDto) { return this.svc.clicks(t.orgId!, pid, q.urlPattern, q); }

  /** Scroll depth: { total, depth: [{pct, reached, share}] }. */
  @NoCapability()
  @Get('scroll') scroll(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: PatternDto) { return this.svc.scroll(t.orgId!, pid, q.urlPattern, q); }

  /** Rage / dead / error clicks per page: [{path, rageClicks, deadClicks, errorClicks, sessions, selectors}]. */
  @NoCapability()
  @Get('frustration') frustration(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: FrustrationDto) { return this.svc.frustration(t.orgId!, pid, q, q.limit ?? 50); }

  /** Latest replay snapshot of a page: { sessionId, seq, showSeq, showAt, url, href, pageViewAt } (chunks 0..showSeq, paused at showAt). */
  @Capability('view_replays') // the background is a DOM snapshot taken from a replay
  @Get('snapshot') snapshot(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: SnapshotDto) { return this.svc.snapshot(t.orgId!, pid, q.urlPattern, q.device); }

  /** Rebuilds one day now (reading a heatmap refreshes today and yesterday, the daily job closes the days before). */
  @MinRole('admin') @Capability('manage_project') @Post('aggregate') @HttpCode(200)
  async aggregate(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: AggregateDto) { return { bins: await this.svc.aggregateDay(t.orgId!, pid, d.day) }; }
}
