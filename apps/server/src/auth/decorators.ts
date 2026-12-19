import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Role } from '../generated/prisma/enums.js';
import { TenantContext, type TenantStore } from '../core/tenant-context.js';
import type { Capability as Cap, CapabilityRule } from './capabilities.js';

export const IS_PUBLIC = 'st:public';
export const NO_TENANT = 'st:no-tenant';
export const MIN_ROLE = 'st:min-role';
export const SCOPE = 'st:scope';
export const RESOURCE = 'st:resource';
export const ALSO_SCOPES = 'st:also-scopes';
export const OPERATOR = 'st:operator';
export const SKIP_RATE_LIMIT = 'st:skip-rate-limit';
export const RATE_TIER = 'st:rate-tier';

/** No authentication at all (ingestion, health, login). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Authenticated, but the route is not bound to an organization (/me, org list, ...). */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Instance operator only (OPERATOR_EMAILS, verified e-mail, no support session). Enforced by the global guard; put it on the controller class so every route is covered. */
export const Operator = () => SetMetadata(OPERATOR, true);
/** Minimum role in the resolved organization/project. Default: viewer for GET/HEAD, member otherwise. */
export const MinRole = (role: Role) => SetMetadata(MIN_ROLE, role);
/** API key scope required. Default: read for GET/HEAD, write otherwise. */
export const Scope = (scope: string) => SetMetadata(SCOPE, scope);
/** Area of the API the route belongs to: a key holding `<resource>:read|write` (not only the `read`/`write` wildcards) may use it. */
export const Resource = (resource: string) => SetMetadata(RESOURCE, resource);
/** Standalone scopes (`export`) that open this route in addition to the read/write scopes of its area. */
export const AlsoScope = (...scopes: string[]) => SetMetadata(ALSO_SCOPES, scopes);
/** Outside the REST per-key bucket because the route enforces its own limit (MCP): no double throttling. */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT, true);

/** Own, larger bucket instead of the default one: uploads arrive in CI bursts of hundreds of files. */
export const RateTier = (tier: 'uploads') => SetMetadata(RATE_TIER, tier);

export const CAPABILITY = 'st:capability';
/**
 * Capability the route needs (see capabilities.ts), checked by the global guard after @MinRole: a member whose custom role removed it
 * gets 403 `capability_required`. Stackable, on a class or a method; class and method entries add up. With `'write'` the entry only
 * counts for routes that change something (not GET/HEAD, not a POST query declared @Scope('read')).
 */
export const Capability = (capability: Cap, on: CapabilityRule['on'] = 'all'): ClassDecorator & MethodDecorator =>
  (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    const where = (descriptor?.value ?? target) as object;
    const prev = (Reflect.getMetadata(CAPABILITY, where) as CapabilityRule[] | undefined) ?? [];
    Reflect.defineMetadata(CAPABILITY, [...prev, { capability, on }], where);
    return descriptor as never;
  };

export const NO_CAPABILITY = 'st:no-capability';
/**
 * The route needs no capability: every member its role lets in may use it, whatever their custom role took away (configuration
 * readers, aggregates, the caller's own membership, owner-only billing). Method only, on purpose: each route without a @Capability
 * is classified on its own, and the e2e sweep fails on a tenant route (core or edition) that has neither, so a new route cannot let
 * a restricted member through by default. Mind a class-level @Capability(x, 'write'): it gives nothing to the read routes of the class.
 */
export const NoCapability = (): MethodDecorator => SetMetadata(NO_CAPABILITY, true) as MethodDecorator;

export const ROLE_RANK: Record<Role, number> ={ viewer: 0, member: 1, admin: 2, owner: 3 };

/** Resolved tenant of the request: { principal, orgId, projectId?, role }. */
export const Tenant = createParamDecorator((_: unknown, _ctx: ExecutionContext): Required<Pick<TenantStore, 'principal' | 'orgId' | 'role'>> & TenantStore =>
  TenantContext.get() as never);
