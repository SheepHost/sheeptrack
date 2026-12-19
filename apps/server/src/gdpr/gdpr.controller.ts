import { Controller, Delete, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { MinRole, Tenant, Capability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { GdprService } from './gdpr.service.js';

export class PersonSearchQuery {
  @ApiPropertyOptional({ description: 'Part of a distinct_id or of an email-like trait (2 to 200 characters)' })
  @IsString() @Length(2, 200) q: string;
}

/** Admin-only (an API key never reaches admin routes). */
@ApiTags('gdpr')
@Capability('view_personal_data')
@Controller('api/v1/projects/:projectId/persons')
export class GdprController {
  constructor(private readonly gdpr: GdprService) {}

  @ApiOperation({ summary: 'Find persons by part of the distinct_id or of an email-like trait (at most 20, most recent first)' })
  @MinRole('admin')
  @Get()
  search(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Query() query: PersonSearchQuery) {
    return this.gdpr.searchPersons(t.orgId!, projectId, query.q.trim());
  }

  @ApiOperation({ summary: 'Right of access: JSON export of everything stored for a person and the identities linked to it' })
  @MinRole('admin')
  @Capability('export_data')
  @Get(':distinctId/export')
  async export(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('distinctId') distinctId: string) {
    return new StreamableFile(Readable.from(await this.gdpr.exportPerson(t.orgId!, projectId, distinctId)), { type: 'application/json' });
  }

  @ApiOperation({ summary: 'Right of erasure: events, sessions, replay chunks (S3 included), person, identity links and cohort memberships' })
  @MinRole('admin')
  @Delete(':distinctId')
  erase(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('distinctId') distinctId: string) {
    return this.gdpr.erasePerson(t.orgId!, projectId, distinctId, t.principal);
  }
}
