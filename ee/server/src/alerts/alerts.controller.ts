import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MinRole, NoCapability, Resource, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { PERSONAL_DATA_DETAIL, personalDataHidden, personalDataRefusal } from '@sheeptrack/server/auth/personal-data.js';
import { personalDataUse } from '@sheeptrack/server/analytics/personal-data.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { UuidParamPipe } from '@sheeptrack/server/core/uuid-param.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { AlertDefinitionDto, CreateAlertDto, TestAlertDto, UpdateAlertDto } from './alerts.dto.js';
import { AlertsService } from './alerts.service.js';

/**
 * Project > Alerts. Reading and deleting stay open to an organization that lost the module (the rules are kept, but no longer evaluated);
 * everything that creates, changes, tries or measures needs it. Members write; viewers do not see the rules (addresses of colleagues, targets).
 */
/**
 * A rule that filters on property values (the URL of a pageview, the properties of a funnel step) counts what those values match, one
 * guess at a time, and the background evaluation then mails the counts: refused to a custom role without view_personal_data, as the
 * analyses refuse the same filters (module custom_roles). No capability covers alerts as such: a member's role decides.
 */
function refusePersonalDefinition(t: TenantStore, d: { urlContains?: string | null; funnel?: unknown }): void {
  if (!personalDataHidden(t)) return;
  if (d.urlContains) throw personalDataRefusal(PERSONAL_DATA_DETAIL.property_filter, t);
  const use = personalDataUse(d.funnel);
  if (use) throw personalDataRefusal(use, t);
}

// Not in the public OpenAPI document (a paid module, driven from the dashboard): the routes are described in docs/api.md.
@ApiExcludeController()
@ApiTags('alerts')
@Resource('alerts')
@Controller('api/v1/projects/:projectId/alerts')
export class AlertsController {
  constructor(private readonly svc: AlertsService) {}

  @NoCapability()
  @MinRole('member')
  @Get()
  list(@Tenant() t: TenantStore, @Param('projectId') projectId: string) { return this.svc.list(t.orgId!, projectId); }

  @ApiOperation({ summary: 'Members of the organization who can receive the e-mail' })
  @NoCapability()
  @MinRole('member')
  @Get('recipients')
  recipients(@Tenant() t: TenantStore) { return this.svc.recipients(t.orgId!); }

  @ApiOperation({ summary: 'The value a definition has right now, and whether it would fire (nothing is saved or sent)' })
  @NoCapability()
  @MinRole('member')
  @RequireModule('alerts')
  @Post('preview')
  @HttpCode(200)
  preview(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: AlertDefinitionDto) {
    refusePersonalDefinition(t, dto);
    return this.svc.preview(t.orgId!, projectId, dto);
  }

  @ApiOperation({ summary: 'Send one test notice to one channel: { ok: true } or { ok: false, code }' })
  @NoCapability()
  @MinRole('member')
  @RequireModule('alerts')
  @Post('test')
  @HttpCode(200)
  test(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: TestAlertDto) { return this.svc.test(t.orgId!, projectId, dto); }

  @ApiOperation({ summary: 'Create an alert. When it has a webhook, the answer carries `webhookSecret`, shown this once' })
  @NoCapability()
  @MinRole('member')
  @RequireModule('alerts')
  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: CreateAlertDto) {
    refusePersonalDefinition(t, dto);
    return this.svc.create(t.orgId!, projectId, t.principal, dto);
  }

  @NoCapability()
  @MinRole('member')
  @Get(':id')
  get(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { return this.svc.get(t.orgId!, projectId, id); }

  @NoCapability()
  @MinRole('member')
  @RequireModule('alerts')
  @Patch(':id')
  update(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string, @Body() dto: UpdateAlertDto) {
    refusePersonalDefinition(t, dto);
    return this.svc.update(t.orgId!, projectId, id, t.principal, dto);
  }

  @ApiOperation({ summary: 'New signing secret for the webhook, shown this once; the old one stops working' })
  @NoCapability()
  @MinRole('member')
  @RequireModule('alerts')
  @Post(':id/webhook-secret')
  @HttpCode(200)
  rotate(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { return this.svc.rotateSecret(t.orgId!, projectId, id, t.principal); }

  @NoCapability()
  @MinRole('member')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', UuidParamPipe) id: string) { await this.svc.remove(t.orgId!, projectId, id, t.principal); }
}
