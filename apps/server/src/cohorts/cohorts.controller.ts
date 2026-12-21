import { Body, Controller, Delete, Get, HttpCode, Header, Param, Patch, Post, Put, Query, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AlsoScope, Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { PERSONAL_DATA_DETAIL, cohortNamesPeople, refusePersonalData } from '../auth/personal-data.js';
import { MemberListBody } from './member-list-body.js';
import { CohortsService } from './cohorts.service.js';
import { CreateCohortDto, MembersQueryDto, SetMembersDto, UpdateCohortDto, type CohortDefinitionDto } from './dto.js';

/**
 * A rule on person traits or on event properties picks people by value: the size of the cohort then answers whether someone with that
 * value exists. Refused to a custom role without view_personal_data, like the property filters of the analyses.
 */
const refuseValueRules = (t: TenantStore, d?: CohortDefinitionDto) => {
  if (d && cohortNamesPeople('dynamic', d)) refusePersonalData(PERSONAL_DATA_DETAIL.person_rule, t);
};
/** A fixed member list is a list of user ids: with it, filtering an analysis by the cohort tells whether those people did something. */
const refuseMemberList = (t: TenantStore, d: { distinctIds?: string[]; csv?: string }) => {
  if (d.distinctIds?.length || d.csv?.trim()) refusePersonalData(PERSONAL_DATA_DETAIL.static_members, t);
};

@ApiTags('cohorts')
@Capability('manage_cohorts', 'write')
@Resource('cohorts')
@Controller('api/v1/projects/:projectId/cohorts')
export class CohortsController {
  constructor(private readonly svc: CohortsService) {}

  @NoCapability()
  @Get() list(@Tenant() t: TenantStore, @Param('projectId') pid: string) { return this.svc.list(t.orgId!, pid); }
  @UseInterceptors(MemberListBody)
  @Post() create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreateCohortDto) { refuseValueRules(t, d.definition); refuseMemberList(t, d); return this.svc.create(t.orgId!, pid, d, t.principal); }
  @NoCapability()
  @Get(':id') get(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string) { return this.svc.get(t.orgId!, pid, id); }
  @Patch(':id') update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: UpdateCohortDto) { refuseValueRules(t, d.definition); return this.svc.update(t.orgId!, pid, id, d, t.principal); }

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
  @UseInterceptors(MemberListBody)
  @Put(':id/members')
  setMembers(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id') id: string, @Body() d: SetMembersDto) { refuseMemberList(t, d); return this.svc.setStaticMembers(t.orgId!, pid, id, d, t.principal); }
}
