import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Resource, Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { IssueDetailQuery, IssuesQuery, UpdateIssueDto } from './dto.js';
import { IssuesService } from './issues.service.js';

/** Errors grouped by fingerprint (FR-DBG-02). */
@ApiTags('issues')
@Resource('errors')
@Controller('api/v1/projects/:projectId/issues')
export class IssuesController {
  constructor(private readonly issues: IssuesService) {}

  @ApiOperation({ summary: 'Filterable list (status, version, period): { items (with replay: latest occurrence in a recorded session, or null), nextCursor }' })
  @Get()
  list(@Param('projectId') projectId: string, @Query() q: IssuesQuery) {
    return this.issues.list(projectId, q);
  }

  @ApiOperation({ summary: '{ issue, occurrences (stack + stackResolved), sessions (touched by the issue, with errorAt and occurrences) }' })
  @Get(':issueId')
  detail(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string, @Query() q: IssueDetailQuery) {
    return this.issues.detail(t.orgId!, projectId, issueId, q);
  }

  @ApiOperation({ summary: 'Resolve, ignore or reopen an issue' })
  @Patch(':issueId')
  setStatus(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string, @Body() dto: UpdateIssueDto) {
    return this.issues.setStatus(t, projectId, issueId, dto);
  }
}
