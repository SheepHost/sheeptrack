import { Injectable } from '@nestjs/common';
import { PrismaService } from '../core/prisma.service.js';

/** Minimal contract the flags module needs from the cohorts module (`CohortsService.isMember` must satisfy it). */
export interface CohortLookup {
  isMember(cohortId: string, distinctId: string): Promise<boolean>;
}

/** Injection token. Rebind to the cohorts module's service with `{ provide: COHORT_LOOKUP, useExisting: CohortsService }`. */
export const COHORT_LOOKUP = Symbol('COHORT_LOOKUP');

/** Fallback used until CohortsService exists: reads the materialized cohort_members rows (tenant of the request). */
@Injectable()
export class CohortMembersFallback implements CohortLookup {
  constructor(private readonly prisma: PrismaService) {}

  async isMember(cohortId: string, distinctId: string): Promise<boolean> {
    return !!(await this.prisma.tenant((tx) => tx.cohortMember.findUnique({ where: { cohortId_distinctId: { cohortId, distinctId } }, select: { cohortId: true } })));
  }
}
