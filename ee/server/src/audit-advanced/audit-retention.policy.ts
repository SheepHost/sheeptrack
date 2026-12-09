import { Inject, Injectable } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { longAuditRetention, type AuditRetentionPolicy } from '@sheeptrack/server/modules/audit-retention.js';

/** Base duration for everyone, the longer one for organizations that have `audit_log_advanced`. */
@Injectable()
export class AuditRetention implements AuditRetentionPolicy {
  constructor(@Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  get baseDays() { return config.auditLog.retentionDays; }

  async daysFor(orgId: string): Promise<number> {
    const { retentionDays: base, advancedRetentionDays: advanced } = config.auditLog;
    return (await this.gate.has(orgId, 'audit_log_advanced')) ? longAuditRetention(base, advanced) : base;
  }
}
