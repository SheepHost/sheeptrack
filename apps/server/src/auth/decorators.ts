import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Role } from '../generated/prisma/enums.js';
import { TenantContext, type TenantStore } from '../core/tenant-context.js';

export const IS_PUBLIC = 'st:public';
export const NO_TENANT = 'st:no-tenant';
export const MIN_ROLE = 'st:min-role';
export const SCOPE = 'st:scope';

/** No authentication at all (ingestion, health, login). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated, but the route is not bound to an organization (/me, org list, ...). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Minimum role in the resolved organization/project. Default: viewer for GET/HEAD, member otherwise. */
export const MinRole = (role: Role) => SetMetadata(MIN_ROLE, role);
/** API key scope required. Default: read for GET/HEAD, write otherwise. */
export const Scope = (scope: string) => SetMetadata(SCOPE, scope);

export const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** Resolved tenant of the request: { principal, orgId, projectId?, role }. */
export const Tenant = createParamDecorator((_: unknown, _ctx: ExecutionContext): Required<Pick<TenantStore, 'principal' | 'orgId' | 'role'>> & TenantStore =>
  TenantContext.get() as never);
