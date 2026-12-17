import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MinRole, Resource, Tenant } from '@sheeptrack/server/auth/decorators.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { UuidParamPipe } from '@sheeptrack/server/core/uuid-param.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { AlertDefinitionDto, CreateAlertDto, TestAlertDto, UpdateAlertDto } from './alerts.dto.js';
import { AlertsService } from './alerts.service.js';

/**
 * Project > Alerts. Reading and deleting stay open to an organization that lost the module (the rules are kept, but no longer evaluated);
 * everything that creates, changes, tries or measures needs it. Members write; viewers do not see the rules (addresses of colleagues, targets).
 */
// Not in the public OpenAPI document (a paid module, driven from the dashboard): the routes are described in docs/api.md.
@ApiExcludeController()
@ApiTags('alerts')
@Resource('alerts')
@Controller('api/v1/projects/:projectId/alerts')
export class AlertsController {
  constructor(private readonly svc: AlertsService) {}

  @MinRole('member')
  @Get()
  list(@Tenant() t: TenantStore, @Param('projectId') projectId: string) { return this.svc.list(t.orgId!, projectId); }

  @ApiOperation({ summary: 'Members of the organization who can receive the e-mail' })
  @MinRole('member')
  @Get('recipients')
  recipients(@Tenant() t: TenantStore) { return this.svc.recipients(t.orgId!); }

  @ApiOperation({ summary: 'The value a definition has right now, and whether it would fire (nothing is saved or sent)' })
  @MinRole('member')
  @RequireModule('alerts')
  @Post('preview')
  @HttpCode(200)
  preview(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: AlertDefinitionDto) { return this.svc.preview(t.orgId!, projectId, dto); }

  @ApiOperation({ summary: 'Send one test notice to one channel: { ok: true } or { ok: false, code }' })
  @MinRole('member')
  @RequireModule('alerts')
  @Post('test')
  @HttpCode(200)
  test(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: TestAlertDto) { return this.svc.test(t.orgId!, projectId, dto); }

  @ApiOperation({ summary: 'Create an alert. When it has a webhook, the answer carries `webhookSecret`, shown this once' })
  @MinRole('member')
  @RequireModule('alerts')
  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: CreateAlertDto) { return this.svc.create(t.orgId!, projectId, t.principal, dto); }

  @MinRole('member')
  @Get(':id')
  get(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { return this.svc.get(t.orgId!, projectId, id); }

  @MinRole('member')
  @RequireModule('alerts')
  @Patch(':id')
  update(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string, @Body() dto: UpdateAlertDto) { return this.svc.update(t.orgId!, projectId, id, t.principal, dto); }

  @ApiOperation({ summary: 'New signing secret for the webhook, shown this once; the old one stops working' })
  @MinRole('member')
  @RequireModule('alerts')
  @Post(':id/webhook-secret')
  @HttpCode(200)
  rotate(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { return this.svc.rotateSecret(t.orgId!, projectId, id, t.principal); }

  @MinRole('member')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { await this.svc.remove(t.orgId!, projectId, id, t.principal); }
}
