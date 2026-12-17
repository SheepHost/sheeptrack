import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { CreateFlagDto, EvaluateFlagDto, ListFlagsQuery, RollbackFlagDto, ToggleFlagDto, UpdateFlagDto } from './dto.js';
import { FlagsService } from './flags.service.js';

/**
 * Flag administration (FR-FLG-01..09, 13). Writes need `member` in dev and owner/admin in prod (checked in the service, FR-FLG-09);
 * every write is audited and refreshes the ingestion cache.
 */
@ApiTags('flags')
@Capability('manage_flags', 'write')
@Resource('flags')
@Controller('api/v1/projects/:projectId/flags')
export class FlagsController {
  constructor(private readonly flags: FlagsService) {}

  @NoCapability()
  @ApiOperation({ summary: 'List flags (filter by environment, state, text, last modification), 500 per page: more pages are announced by the X-Next-Cursor header' })
  @ApiResponse({ status: 200, headers: { 'X-Next-Cursor': { description: 'Present when more flags follow: pass it as `cursor` to get the next page. Absent on the last page.', schema: { type: 'string' } } } })
  @Get()
  async list(@Param('projectId') projectId: string, @Query() q: ListFlagsQuery, @Res({ passthrough: true }) res: Response) {
    const { items, nextCursor } = await this.flags.list(projectId, q);
    if (nextCursor) res.setHeader('X-Next-Cursor', nextCursor); // the body stays an array: existing clients keep working
    return items;
  }

  @ApiOperation({ summary: 'Create a flag. server_only is computed from the rules.' })
  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: CreateFlagDto) {
    return this.flags.create(t, projectId, dto);
  }

  @NoCapability()
  @Get(':flagId')
  get(@Param('projectId') projectId: string, @Param('flagId') flagId: string) {
    return this.flags.get(projectId, flagId);
  }

  @ApiOperation({ summary: 'Update rules, rollout, variants, payloads, schedule, dependency (version +1, history row)' })
  @Patch(':flagId')
  update(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('flagId') flagId: string, @Body() dto: UpdateFlagDto) {
    return this.flags.update(t, projectId, flagId, dto);
  }

  @ApiOperation({ summary: 'Switch the flag on or off (inverts it when "active" is omitted)' })
  @Post(':flagId/toggle')
  @HttpCode(200)
  toggle(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('flagId') flagId: string, @Body() dto: ToggleFlagDto) {
    return this.flags.toggle(t, projectId, flagId, dto.active);
  }

  @ApiOperation({ summary: 'Restore the state of a history version as a new version' })
  @Post(':flagId/rollback')
  @HttpCode(200)
  rollback(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('flagId') flagId: string, @Body() dto: RollbackFlagDto) {
    return this.flags.rollback(t, projectId, flagId, dto.version);
  }

  @NoCapability()
  @ApiOperation({ summary: 'Change history, newest first: { version, changedBy, changedAt, before, after }' })
  @Get(':flagId/history')
  history(@Param('projectId') projectId: string, @Param('flagId') flagId: string) {
    return this.flags.history(projectId, flagId);
  }

  @ApiOperation({ summary: 'Preview the result for a distinct id (stored traits and cohorts included) and properties: { enabled, variant?, payload? }' })
  @Post(':flagId/evaluate')
  @HttpCode(200)
  evaluate(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('flagId') flagId: string, @Body() dto: EvaluateFlagDto) {
    return this.flags.evaluate(t, projectId, flagId, dto);
  }

  @Delete(':flagId')
  @HttpCode(204)
  remove(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('flagId') flagId: string) {
    return this.flags.remove(t, projectId, flagId);
  }
}
