import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, UseInterceptors } from '@nestjs/common';
import { RequestSignalInterceptor } from '../core/request-signal.js';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Capability, Resource, Tenant, NoCapability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { DashboardsService } from './dashboards.service.js';
import { AnnotationDto, AnnotationsQueryDto, CreateDashboardDto, UpdateAnnotationDto, UpdateDashboardDto } from './dto.js';

const userId = (t: TenantStore) => (t.principal?.kind === 'user' ? t.principal.id : undefined);

@ApiTags('dashboards')
@Capability('edit_dashboards', 'write')
@Resource('dashboards')
@UseInterceptors(RequestSignalInterceptor)
@Controller('api/v1/projects/:projectId/dashboards')
export class DashboardsController {
  constructor(private readonly svc: DashboardsService) {}

  @NoCapability()
  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string) { return this.svc.list(t.orgId!, pid); }
  @Post() create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreateDashboardDto) { return this.svc.create(t.orgId!, pid, userId(t), d); }
  @NoCapability()
  @Get(':id') get(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.get(t.orgId!, pid, id); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateDashboardDto) { return this.svc.update(t.orgId!, pid, id, d); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.remove(t.orgId!, pid, id); }

  /** Runs every widget query: [{ id, type, result | error }]. */
  @NoCapability()
  @Get(':id/results') results(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.results(t.orgId!, pid, id); }
}

/** Chart annotations: deployments, campaigns (FR-ADV-10). */
@ApiTags('dashboards')
@Capability('edit_dashboards', 'write')
@Resource('dashboards')
@Controller('api/v1/projects/:projectId/annotations')
export class AnnotationsController {
  constructor(private readonly svc: DashboardsService) {}

  @NoCapability()
  @ApiOperation({ summary: 'List annotations, oldest first, 1000 per page: more pages are announced by the X-Next-Cursor header' })
  @ApiResponse({ status: 200, headers: { 'X-Next-Cursor': { description: 'Present when more notes follow: pass it as `cursor` (same dateFrom and dateTo). Absent on the last page.', schema: { type: 'string' } } } })
  @Get()
  async list(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: AnnotationsQueryDto, @Res({ passthrough: true }) res: Response) {
    const { items, nextCursor } = await this.svc.annotationsPage(t.orgId!, pid, q.dateFrom, q.dateTo, q.cursor);
    if (nextCursor) res.setHeader('X-Next-Cursor', nextCursor); // the body stays an array: existing clients keep working
    return items;
  }
  @Post() add(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: AnnotationDto) { return this.svc.addAnnotationAudited(t.orgId!, pid, t.principal, d, 'api'); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateAnnotationDto) { return this.svc.updateAnnotation(t.orgId!, pid, id, d); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.removeAnnotation(t.orgId!, pid, id); }
}
