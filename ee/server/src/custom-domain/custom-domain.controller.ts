import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiExcludeController, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { Capability, MinRole, NoCapability, NoTenant, Operator, Tenant } from '@sheeptrack/server/auth/decorators.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { CustomDomainService } from './custom-domain.service.js';

export class AddCustomDomainDto {
  @ApiProperty({ description: 'Subdomain of your site, such as stats.example.com (international names are accepted and stored as punycode)', example: 'stats.example.com' })
  @IsString() @Length(1, 300) hostname: string;
}

/**
 * Project > Installation > Custom domain (paid module `custom_domain`). Adding a domain and checking it need the module; reading and
 * removing stay open, so an organization that lost it can still see the grace period and clean up.
 */
@ApiExcludeController() // dashboard only, like the GitHub settings: not part of the public API document
@Capability('manage_project', 'write') // project settings; reading the list stays open
@Controller('api/v1/projects/:projectId/custom-domains')
export class CustomDomainController {
  constructor(private readonly svc: CustomDomainService) {}

  @NoCapability()
  @MinRole('viewer')
  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Tenant() t: TenantStore, @Param('projectId') projectId: string) { return this.svc.view(t.orgId!, projectId); }

  /** Registers the host name and runs a first DNS check; the answer carries the CNAME and TXT records to add. */
  @MinRole('admin')
  @RequireModule('custom_domain')
  @Post()
  add(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: AddCustomDomainDto) { return this.svc.add(t.orgId!, projectId, t.principal, dto.hostname); }

  /** Runs the DNS (and, once verified, certificate) check now. At most once every 10 s per domain (429 otherwise). */
  @MinRole('admin')
  @RequireModule('custom_domain')
  @Post(':id/check')
  @HttpCode(200)
  check(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', ParseUUIDPipe) id: string) { return this.svc.checkNow(t.orgId!, projectId, id); }

  /** Stops serving the domain and removes it from the proxy (Dokploy) when the instance manages it. */
  @MinRole('admin')
  @Delete(':id')
  @HttpCode(200)
  remove(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(t.orgId!, projectId, t.principal, id); }
}

/** Administration > Domains: every customer domain of the instance, and what the operator does by hand when Dokploy's API is not set up. */
@ApiTags('operator')
@NoTenant()
@Operator()
@Controller('api/v1/operator/custom-domains')
export class CustomDomainOperatorController {
  constructor(private readonly svc: CustomDomainService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list() { return this.svc.operatorList(); }

  @Post(':id/activate')
  @HttpCode(200)
  activate(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string) { return this.svc.operatorActivate(t.principal, id); }

  @Post(':id/forget')
  @HttpCode(200)
  forget(@Tenant() t: TenantStore, @Param('id', ParseUUIDPipe) id: string) { return this.svc.operatorForget(t.principal, id); }

  /** Compose targets: Traefik applies domain changes at the next deployment; this asks Dokploy for one (it rebuilds and restarts the app). */
  @Post('redeploy')
  @HttpCode(202)
  redeploy(@Tenant() t: TenantStore) { return this.svc.operatorRedeploy(t.principal); }
}
