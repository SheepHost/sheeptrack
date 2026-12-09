import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseInterceptors } from '@nestjs/common';
import { RequestSignalInterceptor } from '../core/request-signal.js';
import { ApiTags } from '@nestjs/swagger';
import { Resource, Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { DashboardsService } from './dashboards.service.js';
import { AnnotationDto, AnnotationsQueryDto, CreateDashboardDto, UpdateAnnotationDto, UpdateDashboardDto } from './dto.js';

const userId = (t: TenantStore) => (t.principal?.kind === 'user' ? t.principal.id : undefined);

@ApiTags('dashboards')
@Resource('dashboards')
@UseInterceptors(RequestSignalInterceptor)
@Controller('api/v1/projects/:projectId/dashboards')
export class DashboardsController {
  constructor(private readonly svc: DashboardsService) {}

  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string) { return this.svc.list(t.orgId!, pid); }
  @Post() create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreateDashboardDto) { return this.svc.create(t.orgId!, pid, userId(t), d); }
  @Get(':id') get(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.get(t.orgId!, pid, id); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateDashboardDto) { return this.svc.update(t.orgId!, pid, id, d); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.remove(t.orgId!, pid, id); }

  /** Runs every widget query: [{ id, type, result | error }]. */
  @Get(':id/results') results(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.results(t.orgId!, pid, id); }
}

/** Chart annotations: deployments, campaigns (FR-ADV-10). */
@ApiTags('dashboards')
@Resource('dashboards')
@Controller('api/v1/projects/:projectId/annotations')
export class AnnotationsController {
  constructor(private readonly svc: DashboardsService) {}

  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: AnnotationsQueryDto) { return this.svc.annotations(t.orgId!, pid, q.dateFrom, q.dateTo); }
  @Post() add(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: AnnotationDto) { return this.svc.addAnnotationAudited(t.orgId!, pid, t.principal, d, 'api'); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateAnnotationDto) { return this.svc.updateAnnotation(t.orgId!, pid, id, d); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.removeAnnotation(t.orgId!, pid, id); }
}
