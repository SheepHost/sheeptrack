import { ConflictException } from '@nestjs/common';
import { TooManyRequestsException } from '../core/too-many-requests.js';

/** Seconds a refused client should wait before trying again when the instance is at its export limit. */
export const EXPORT_RETRY_AFTER_S = 60;

/**
 * Admission control for organization exports: each one reads the database page by page for as long as it runs (minutes for a big organization),
 * so unbounded exports would load the pool and the database for every tenant. At most one per organization (409) and `max` at once on this
 * instance (429 + Retry-After). Across replicas the per-organization rule is enforced by an advisory lock in the controller.
 */
export class ExportGate {
  private readonly orgs = new Set<string>();

  constructor(private readonly max: number) {}

  get running() {
    return this.orgs.size;
  }

  /** Takes a slot and returns its release function (idempotent), or throws 409 / 429. */
  acquire(orgId: string): () => void {
    if (this.orgs.has(orgId)) throw new ConflictException('An export is already running for this organization: wait for it to finish');
    if (this.orgs.size >= this.max) throw new TooManyRequestsException(EXPORT_RETRY_AFTER_S, 'Too many exports are running right now: try again in a minute');
    this.orgs.add(orgId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.orgs.delete(orgId);
    };
  }
}
