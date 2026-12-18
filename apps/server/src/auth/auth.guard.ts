import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { Role } from '../generated/prisma/enums.js';
import { config } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { TenantContext, type Principal } from '../core/tenant-context.js';
import { AuthService } from './auth.service.js';
import { CapabilityRequiredException, inactiveRoleMessage, missingCapability, neededCapabilities, type CapabilityRule, type Restriction } from './capabilities.js';
import { IS_PUBLIC, MIN_ROLE, NO_TENANT, OPERATOR, RATE_TIER, SKIP_RATE_LIMIT, RESOURCE, ROLE_RANK, SCOPE, ALSO_SCOPES, CAPABILITY } from './decorators.js';
import { Restrictions, effectiveRole } from './restrictions.service.js';
import { canWrite, hasScope, missingScope } from './scopes.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** API keys act at most as a member (write scope) and never reach admin routes. */
const apiKeyRole = (p: Principal): Role => (canWrite(p.scopes) ? 'member' : 'viewer');

/** Route metadata, handler first, then controller. */
type Meta = <T>(key: string) => T | undefined;

/** Organization (and project) a request acts on, with the caller's built-in role and custom role there. */
interface ResolvedTenant { orgId: string; projectId?: string; role: Role; customRoleId?: string | null }

/** An API key needs the route's scope (read for GET/HEAD, write otherwise, unless @Scope says), or one of its @AlsoScopes. */
function checkKeyScope(p: Principal, read: boolean, meta: Meta): void {
  const scope = meta<string>(SCOPE) ?? (read ? 'read' : 'write');
  const resource = meta<string>(RESOURCE);
  const also = meta<string[]>(ALSO_SCOPES) ?? [];
  if (!hasScope(p.scopes, scope, resource) && !also.some((s) => p.scopes?.includes(s))) throw new ForbiddenException(`API key lacks scope ${missingScope(scope, resource)}`);
}

/**
 * The effective role (built-in role lowered by the custom role) must reach the route's minimum. When only the custom role's base keeps
 * the member out, the refusal names that role, or says the role cannot be applied when the server cannot read it.
 */
function checkRole(builtIn: Role, effective: Role, restriction: Restriction | null, min: Role, viaApiKey: boolean): void {
  if (ROLE_RANK[effective] >= ROLE_RANK[min]) return;
  if (!restriction || ROLE_RANK[builtIn] < ROLE_RANK[min]) throw new ForbiddenException('Insufficient role');
  if (restriction.inactive) throw new ForbiddenException(inactiveRoleMessage(viaApiKey));
  throw new ForbiddenException(`Your role "${restriction.name}" is based on ${restriction.baseRole}, which cannot do this`);
}

/**
 * Global guard for every controller (opt out with @Public()).
 * Tenant resolution convention for all /api/v1 routes:
 *  - a `:projectId` route param  → that project's organization (+ per-project role override),
 *  - else an `:orgId` route param → that organization,
 *  - else the current organization of the session (switch-org) or of the API key.
 * Unknown or foreign project/org → 404 (no existence oracle). The result lands in TenantContext,
 * so services just call prisma.tenant(tx => …).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  // Keyed by API key id, which only exists for authenticated keys: bounded, self-cleaning.
  private readonly limiter = new RateLimiter();

  constructor(private readonly reflector: Reflector, private readonly auth: AuthService, private readonly prisma: PrismaService, private readonly restrictions: Restrictions) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const meta: Meta = (key) => this.reflector.getAllAndOverride(key, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>(IS_PUBLIC)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const read = req.method === 'GET' || req.method === 'HEAD';
    const principal = await this.authenticate(req, read, meta);
    TenantContext.set({ principal });
    if (principal.kind === 'api_key' && !meta<boolean>(SKIP_RATE_LIMIT)) this.rateLimit(ctx, principal, meta<string>(RATE_TIER));
    if (meta<boolean>(OPERATOR)) await this.checkOperator(principal);
    if (meta<boolean>(NO_TENANT)) return true;

    const tenant = await this.resolve(principal, (req.params ?? {}) as Record<string, string>);
    if (principal.kind === 'api_key') checkKeyScope(principal, read, meta);
    // Custom role (module custom_roles): the member's own, or for an API key the one of the member who created it, on the key's project.
    const restriction = await this.restrictionOf(principal, tenant);
    const role = effectiveRole(tenant.role, restriction);
    checkRole(tenant.role, role, restriction, meta<Role>(MIN_ROLE) ?? (read ? 'viewer' : 'member'), principal.kind === 'api_key');
    const write = !read && meta<string>(SCOPE) !== 'read';
    const rules = this.reflector.getAllAndMerge<CapabilityRule[]>(CAPABILITY, [ctx.getHandler(), ctx.getClass()]);
    const missing = missingCapability(neededCapabilities(rules, write), restriction);
    if (missing) throw new CapabilityRequiredException(missing, restriction!, principal.kind === 'api_key');
    TenantContext.set({ ...tenant, role, restriction });
    return true;
  }

  /** The caller, refused when unknown, when a cookie session writes without its CSRF token, or when a support session writes. */
  private async authenticate(req: Request, read: boolean, meta: Meta): Promise<Principal> {
    const principal = await this.auth.authenticate(req);
    if (!principal) throw new UnauthorizedException();
    if (principal.kind === 'user' && !read && !this.auth.csrfOk(req)) throw new ForbiddenException('CSRF token missing or invalid');
    // A support session is read-only, so nothing it creates (invitation, role, key, share link) outlives the grant.
    // Allow-list: POST queries declared as reads with @Scope('read') (analytics).
    if (principal.support && !read && meta<string>(SCOPE) !== 'read') throw new ForbiddenException('Not available during a support session');
    return principal;
  }

  /** @Operator(): only a signed-in user (never a key nor a support session) listed as an operator. */
  private async checkOperator(p: Principal): Promise<void> {
    if (p.kind !== 'user' || p.support || !(await this.auth.isOperator(p.id))) throw new ForbiddenException();
  }

  private async restrictionOf(p: Principal, tenant: { orgId: string; projectId?: string; customRoleId?: string | null }): Promise<Restriction | null> {
    if (p.kind === 'user') return this.restrictions.of(tenant.orgId, tenant.customRoleId);
    // A key never does more than the member who created it may do now (a key whose creator left was revoked with the membership).
    if (!p.createdBy) return null;
    const access = await this.restrictions.access(p.createdBy, tenant.orgId, p.projectId);
    return access ? this.restrictions.of(tenant.orgId, access.customRoleId) : null;
  }

  /** Per-key token bucket for the REST API; RateLimit-* headers on every answer, Retry-After on the 429. */
  private rateLimit(ctx: ExecutionContext, p: Principal, tier?: string): void {
    const { perSecond, burst } = tier === 'uploads' ? config.apiRate.uploads : config.apiRate;
    const r = this.limiter.check(`${tier ?? 'api'}:${p.id}`, perSecond, burst);
    const res = ctx.switchToHttp().getResponse<Response>();
    res.setHeader('RateLimit-Limit', String(burst));
    res.setHeader('RateLimit-Remaining', String(r.remaining));
    res.setHeader('RateLimit-Reset', String(r.resetSeconds));
    if (r.wait) throw new TooManyRequestsException(r.wait, `API rate limit exceeded (${perSecond} requests per second, burst ${burst}): retry after ${r.wait} s`);
  }

  private async resolve(p: Principal, params: Record<string, string>): Promise<ResolvedTenant> {
    if (params.projectId) return this.resolveProject(p, params.projectId);
    return this.resolveOrg(p, params.orgId);
  }

  /** A `:projectId` route: that project's organization, and for a user the project override when there is one. */
  private async resolveProject(p: Principal, projectId: string): Promise<ResolvedTenant> {
    if (!UUID_RE.test(projectId)) throw new NotFoundException();
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { organizationId: true } });
    if (!project || (p.support && project.organizationId !== p.orgId)) throw new NotFoundException(); // support stays in the granting org
    const orgId = project.organizationId;
    if (p.kind === 'api_key') {
      if (p.projectId !== projectId) throw new NotFoundException();
      return { orgId, projectId, role: apiKeyRole(p) };
    }
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: orgId } } });
    if (!m) throw new NotFoundException();
    if (m.role === 'owner') return { orgId, projectId, role: m.role, customRoleId: null }; // owners are never overridden nor restricted
    const override = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: p.id } } });
    // The project override, when there is one, replaces both the organization role and its custom role.
    const access = override ?? m;
    return { orgId, projectId, role: access.role, customRoleId: access.customRoleId };
  }

  /** An `:orgId` route, else the current organization of the session or of the API key. */
  private async resolveOrg(p: Principal, orgParam: string | undefined): Promise<ResolvedTenant> {
    if (orgParam && !UUID_RE.test(orgParam)) throw new NotFoundException();
    const orgId = orgParam ?? p.orgId;
    if (!orgId) throw new ForbiddenException('No organization selected');
    if (p.support && orgId !== p.orgId) throw new NotFoundException();
    if (p.kind === 'api_key') {
      if (p.orgId !== orgId) throw new NotFoundException();
      return { orgId, projectId: p.projectId, role: apiKeyRole(p) };
    }
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: orgId } } });
    if (!m) throw orgParam ? new NotFoundException() : new ForbiddenException('Not a member of the current organization');
    return { orgId, role: m.role, customRoleId: m.role === 'owner' ? null : m.customRoleId };
  }
}
