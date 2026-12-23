import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { pathOnly, personalDataHidden } from '../auth/personal-data.js';
import type { TenantStore } from '../core/tenant-context.js';
import { IssueDetailQuery, IssuesQuery, UpdateIssueDto } from './dto.js';
import { IssuesService } from './issues.service.js';

/** Issue detail for a member whose custom role removed view_personal_data (module custom_roles). */
export const withoutPersons = <T extends { occurrences: { distinctId: unknown; url: unknown }[]; sessions: { distinctId: unknown }[] }>(d: T): T => ({
  ...d,
  occurrences: d.occurrences.map((o) => ({ ...o, distinctId: null, url: pathOnly(o.url) })),
  sessions: d.sessions.map((s) => ({ ...s, distinctId: null })),
});

/** Errors grouped by fingerprint (FR-DBG-02). */
@ApiTags('issues')
@Capability('manage_issues', 'write')
@Resource('errors')
@Controller('api/v1/projects/:projectId/issues')
export class IssuesController {
  constructor(private readonly issues: IssuesService) {}

  @NoCapability()
  @ApiOperation({ summary: 'Filterable list (status, version, period): { items (with people affected and main page over the period, what the last visitor saw, replay: latest occurrence in a recorded session, or null), nextCursor }' })
  @Get()
  list(@Param('projectId') projectId: string, @Query() q: IssuesQuery) {
    return this.issues.list(projectId, q);
  }

  @NoCapability()
  @ApiOperation({ summary: '{ issue, occurrences (stack + stackResolved), sessions (touched by the issue, with errorAt and occurrences), impact (people, occurrences and main pages over the period), seen }' })
  @Get(':issueId')
  async detail(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string, @Query() q: IssueDetailQuery) {
    const out = await this.issues.detail(t.orgId!, projectId, issueId, q);
    // A custom role without personal data still triages errors: stacks and counts stay, who hit them and on which full URL go.
    return personalDataHidden(t) ? withoutPersons(out) : out;
  }

  @ApiOperation({ summary: 'Resolve, ignore or reopen an issue' })
  @Patch(':issueId')
  setStatus(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string, @Body() dto: UpdateIssueDto) {
    return this.issues.setStatus(t, projectId, issueId, dto);
  }
}
