import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException } from '@nestjs/common';
import type { Role } from '../generated/prisma/enums.js';

export interface Principal {
  kind: 'user' | 'api_key';
  /** user id, or api key id */
  id: string;
  /** Organization claimed by the session cookie (current org) or owning the API key. */
  orgId?: string;
  /** API keys are bound to one project. */
  projectId?: string;
  scopes?: string[];
  /** Operator acting as this user under a support grant (FR-ORG-13); expiresAt = unix ms. */
  support?: { operatorId: string; expiresAt: number };
}

export interface TenantStore {
  principal?: Principal;
  orgId?: string;
  projectId?: string;
  role?: Role;
}

const als = new AsyncLocalStorage<TenantStore>();

/** Per-request tenant, filled by AuthGuard. Read it with TenantContext.orgId() or PrismaService.tenant(). */
export const TenantContext = {
  run<T>(fn: () => T): T {
    return als.run({}, fn);
  },
  get(): TenantStore {
    return als.getStore() ?? {};
  },
  set(values: TenantStore): void {
    const s = als.getStore();
    if (s) Object.assign(s, values);
  },
  orgId(): string {
    const id = als.getStore()?.orgId;
    if (!id) throw new ForbiddenException('No organization context');
    return id;
  },
};
