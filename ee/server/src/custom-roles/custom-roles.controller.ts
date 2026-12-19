import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Capability, MinRole, Tenant, NoCapability } from '@sheeptrack/server/auth/decorators.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { AssignCustomRoleDto, AssignProjectCustomRoleDto, CreateCustomRoleDto, DeleteCustomRoleQuery, UpdateCustomRoleDto } from './custom-roles.dto.js';
import { capabilityCatalog, CustomRolesService, parseReplacement } from './custom-roles.service.js';

/**
 * Organization > Roles (module `custom_roles`). Creating, editing and assigning need the module; reading, deleting a role (its members
 * move to a built-in role) and taking a role away from a member stay open, so an organization that lost the module can always lift
 * its restrictions. Every write needs an admin without a custom role (`manage_members`, which no custom role keeps).
 */
@ApiTags('custom-roles')
@MinRole('admin')
@Capability('manage_members', 'write')
@Controller('api/v1/organizations/:orgId')
export class CustomRolesController {
  constructor(private readonly svc: CustomRolesService) {}

  @NoCapability()
  @Get('custom-roles')
  async list(@Param('orgId') orgId: string) {
    const [roles, moduleActive] = await Promise.all([this.svc.list(orgId), this.svc.moduleActive(orgId)]);
    return { moduleActive, capabilities: capabilityCatalog(), roles };
  }

  @RequireModule('custom_roles')
  @Post('custom-roles')
  create(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CreateCustomRoleDto) {
    return this.svc.create(orgId, t.principal, dto);
  }

  @RequireModule('custom_roles')
  @Patch('custom-roles/:roleId')
  update(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('roleId', ParseUUIDPipe) roleId: string, @Body() dto: UpdateCustomRoleDto) {
    return this.svc.update(orgId, t.principal, roleId, dto);
  }

  @Delete('custom-roles/:roleId') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('roleId', ParseUUIDPipe) roleId: string, @Query() q: DeleteCustomRoleQuery) {
    await this.svc.remove(orgId, t.principal, roleId, parseReplacement(q.replaceWith));
  }

  @Put('members/:userId/custom-role')
  assign(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: AssignCustomRoleDto) {
    return this.svc.assign(orgId, t.principal, userId, dto.customRoleId);
  }
}

/** A custom role on one project (replaces the organization role there). Taking it away is the core's DELETE /projects/:projectId/members/:userId. */
@ApiTags('custom-roles')
@MinRole('admin')
@Capability('manage_members')
@Controller('api/v1/projects/:projectId/members/:userId/custom-role')
export class ProjectCustomRolesController {
  constructor(private readonly svc: CustomRolesService) {}

  @RequireModule('custom_roles')
  @Put()
  assign(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: AssignProjectCustomRoleDto) {
    return this.svc.assign(t.orgId!, t.principal, userId, dto.customRoleId, projectId);
  }
}
