import { Module } from '@nestjs/common';
import { ScimAdminController } from './scim-admin.controller.js';
import { ScimController } from './scim.controller.js';
import { ScimGuard } from './scim.guard.js';
import { ScimService } from './scim.service.js';

/**
 * SCIM 2.0 provisioning (module `scim`, Enterprise). PrismaService, AuditService, EntitlementsService and the module gate come from the
 * core's global modules. To map groups to custom roles later, a module provides SCIM_ROLE_MAPPER (scim-roles.ts) globally.
 */
@Module({
  controllers: [ScimController, ScimAdminController],
  providers: [ScimService, ScimGuard],
})
export class ScimModule {}
