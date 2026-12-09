import { Global, Module } from '@nestjs/common';
import { AUDIT_RETENTION } from '@sheeptrack/server/modules/audit-retention.js';
import { AuditAdvancedController } from './audit-advanced.controller.js';
import { AuditRetention } from './audit-retention.policy.js';

/** Global: the core retention job finds the policy by its token without importing this module. */
@Global()
@Module({
  controllers: [AuditAdvancedController],
  providers: [AuditRetention, { provide: AUDIT_RETENTION, useExisting: AuditRetention }],
  exports: [AUDIT_RETENTION],
})
export class AuditAdvancedModule {}
