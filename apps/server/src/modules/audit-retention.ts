/**
 * What the core knows of the long audit log retention, which lives in ee/ (`audit_log_advanced`). The daily retention job asks
 * for this token; without it every organization gets the base duration, so the core never imports ee/.
 */
export const AUDIT_RETENTION = Symbol.for('sheeptrack.audit-retention');

export interface AuditRetentionPolicy {
  /** Days an organization's audit entries are kept; 0 = forever. A rejection means "unknown": the job skips that organization. */
  daysFor(orgId: string): Promise<number>;
}

/** The longer duration of the module can never be shorter than the base one; 0 (forever) on either side wins. */
export function longAuditRetention(base: number, advanced: number): number {
  return base === 0 || advanced === 0 ? 0 : Math.max(base, advanced);
}
