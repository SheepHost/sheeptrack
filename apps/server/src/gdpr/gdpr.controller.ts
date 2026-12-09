import { Controller, Delete, Get, Param, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { MinRole, Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { GdprService } from './gdpr.service.js';

/** Admin-only (an API key never reaches admin routes). */
@ApiTags('gdpr')
@Controller('api/v1/projects/:projectId/persons')
export class GdprController {
  constructor(private readonly gdpr: GdprService) {}

  @ApiOperation({ summary: 'Right of access: JSON export of everything stored for a person and the identities linked to it' })
  @MinRole('admin')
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
