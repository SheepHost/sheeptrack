import { Global, Module } from '@nestjs/common';
import { AuthModule } from '@sheeptrack/server/auth/auth.module.js';
import { SSO_ENFORCEMENT } from '@sheeptrack/server/auth/sso-enforcement.js';
import { SsoAuthController } from './sso-auth.controller.js';
import { SsoEnforcementProvider } from './sso-enforcement.provider.js';
import { SsoController } from './sso.controller.js';
import { SsoService } from './sso.service.js';

/** Global: AuthService (core) finds the enforcement by its token, without importing this module. */
@Global()
@Module({
  imports: [AuthModule],
  controllers: [SsoController, SsoAuthController],
  providers: [SsoService, SsoEnforcementProvider, { provide: SSO_ENFORCEMENT, useExisting: SsoEnforcementProvider }],
  exports: [SSO_ENFORCEMENT],
})
export class SsoModule {}
