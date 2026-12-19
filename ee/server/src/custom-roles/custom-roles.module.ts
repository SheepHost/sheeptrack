import { Global, Module } from '@nestjs/common';
import { CUSTOM_ROLES } from '@sheeptrack/server/modules/custom-roles.js';
import { CustomRoleResolverProvider } from './custom-role-resolver.provider.js';
import { CustomRolesController, ProjectCustomRolesController } from './custom-roles.controller.js';
import { CustomRolesService } from './custom-roles.service.js';

/** Global: the core guard finds the resolver by its token without importing this module; SCIM (ee/) can inject the service to assign roles. */
@Global()
@Module({
  controllers: [CustomRolesController, ProjectCustomRolesController],
  providers: [CustomRolesService, CustomRoleResolverProvider, { provide: CUSTOM_ROLES, useExisting: CustomRoleResolverProvider }],
  exports: [CUSTOM_ROLES, CustomRolesService],
})
export class CustomRolesModule {}
