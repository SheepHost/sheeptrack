import { Body, Controller, Delete, Get, HttpCode, Header, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AlsoScope, Resource, Tenant, Capability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { CohortsService } from './cohorts.service.js';
import { CreateCohortDto, MembersQueryDto, SetMembersDto, UpdateCohortDto } from './dto.js';

@ApiTags('cohorts')
@Capability('manage_cohorts', 'write')
@Resource('cohorts')
@Controller('api/v1/projects/:projectId/cohorts')
export class CohortsController {
  constructor(private readonly svc: CohortsService) {}

  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string) { return this.svc.list(t.orgId!, pid); }
  @Post() create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreateCohortDto) { return this.svc.create(t.orgId!, pid, d, t.principal); }
  @Get(':id') get(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.get(t.orgId!, pid, id); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateCohortDto) { return this.svc.update(t.orgId!, pid, id, d, t.principal); }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { await this.svc.remove(t.orgId!, pid, id, t.principal); }

  @Post(':id/recompute') recompute(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.recompute(t.orgId!, pid, id, t.principal); }

  @Capability('view_personal_data')
  @Get(':id/members')
  members(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Query() q: MembersQueryDto) {
    return this.svc.members(t.orgId!, pid, id, q.limit ?? 100, q.offset ?? 0);
  }

  /** Also opened by the standalone `export` scope: a key that may only download member lists. */
  @Capability('view_personal_data') @Capability('export_data')
  @Get(':id/members.csv') @AlsoScope('export') @Header('Content-Type', 'text/csv; charset=utf-8')
  csv(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.csv(t.orgId!, pid, id); }

  /** Static cohorts: replaces the member list (JSON ids and/or CSV text). */
  @Put(':id/members')
  setMembers(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: SetMembersDto) { return this.svc.setStaticMembers(t.orgId!, pid, id, d, t.principal); }
}
