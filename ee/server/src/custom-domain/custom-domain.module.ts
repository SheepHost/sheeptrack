import { Global, Module } from '@nestjs/common';
import { CUSTOM_HOSTS } from '@sheeptrack/server/modules/custom-hosts.js';
import { CustomDomainController, CustomDomainOperatorController } from './custom-domain.controller.js';
import { CustomDomainService } from './custom-domain.service.js';

/** Global: the core's host middleware (app.ts) and the install snippet find the domains by the CUSTOM_HOSTS token, without importing this module. */
@Global()
@Module({
  controllers: [CustomDomainController, CustomDomainOperatorController],
  providers: [CustomDomainService, { provide: CUSTOM_HOSTS, useExisting: CustomDomainService }],
  exports: [CustomDomainService, CUSTOM_HOSTS],
})
export class CustomDomainModule {}
