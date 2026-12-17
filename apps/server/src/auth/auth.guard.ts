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
import { CapabilityRequiredException, missingCapability, neededCapabilities, type CapabilityRule, type Restriction } from './capabilities.js';
import { IS_PUBLIC, MIN_ROLE, NO_TENANT, OPERATOR, RATE_TIER, SKIP_RATE_LIMIT, RESOURCE, ROLE_RANK, SCOPE, ALSO_SCOPES, CAPABILITY } from './decorators.js';
import { Restrictions, effectiveRole } from './restrictions.service.js';
import { canWrite, hasScope, missingScope } from './scopes.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** API keys act at most as a member (write scope) and never reach admin routes. */
const apiKeyRole = (p: Principal): Role => (canWrite(p.scopes) ? 'member' : 'viewer');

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
    const meta = <T>(key: string) => this.reflector.getAllAndOverride<T>(key, [ctx.getHandler(), ctx.getClass()]);
    if (meta<boolean>(IS_PUBLIC)) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const principal = await this.auth.authenticate(req);
    if (!principal) throw new UnauthorizedException();
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (principal.kind === 'user' && !read && !this.auth.csrfOk(req)) throw new ForbiddenException('CSRF token missing or invalid');
    // A support session is read-only, so nothing it creates (invitation, role, key, share link) outlives the grant.
    // Allow-list: POST queries declared as reads with @Scope('read') (analytics).
    if (principal.support && !read && meta<string>(SCOPE) !== 'read') throw new ForbiddenException('Not available during a support session');
    TenantContext.set({ principal });
    if (principal.kind === 'api_key' && !meta<boolean>(SKIP_RATE_LIMIT)) this.rateLimit(ctx, principal, meta<string>(RATE_TIER));
    if (meta<boolean>(OPERATOR) && (principal.kind !== 'user' || principal.support || !(await this.auth.isOperator(principal.id)))) throw new ForbiddenException();
    if (meta<boolean>(NO_TENANT)) return true;

    const tenant = await this.resolve(principal, (req.params ?? {}) as Record<string, string>);
    if (principal.kind === 'api_key') {
      const scope = meta<string>(SCOPE) ?? (read ? 'read' : 'write');
      const resource = meta<string>(RESOURCE);
      const also = meta<string[]>(ALSO_SCOPES) ?? [];
      if (!hasScope(principal.scopes, scope, resource) && !also.some((s) => principal.scopes?.includes(s))) throw new ForbiddenException(`API key lacks scope ${missingScope(scope, resource)}`);
    }
    // Custom role (module custom_roles): the member's own, or for an API key the one of the member who created it, on the key's project.
    const restriction = await this.restrictionOf(principal, tenant);
    const role = effectiveRole(tenant.role, restriction);
    const min = meta<Role>(MIN_ROLE) ?? (read ? 'viewer' : 'member');
    if (ROLE_RANK[role] < ROLE_RANK[min]) {
      throw new ForbiddenException(restriction && ROLE_RANK[tenant.role] >= ROLE_RANK[min] ? `Your role "${restriction.name}" is based on ${restriction.baseRole}, which cannot do this` : 'Insufficient role');
    }
    const write = !read && meta<string>(SCOPE) !== 'read';
    const rules = this.reflector.getAllAndMerge<CapabilityRule[]>(CAPABILITY, [ctx.getHandler(), ctx.getClass()]);
    const missing = missingCapability(neededCapabilities(rules, write), restriction);
    if (missing) throw new CapabilityRequiredException(missing, restriction!, principal.kind === 'api_key');
    TenantContext.set({ ...tenant, role, restriction });
    return true;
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

  private async resolve(p: Principal, params: Record<string, string>): Promise<{ orgId: string; projectId?: string; role: Role; customRoleId?: string | null }> {
    if (params.projectId) {
      if (!UUID_RE.test(params.projectId)) throw new NotFoundException();
      const project = await this.prisma.project.findUnique({ where: { id: params.projectId }, select: { organizationId: true } });
      if (!project || (p.support && project.organizationId !== p.orgId)) throw new NotFoundException(); // support stays in the granting org
      const orgId = project.organizationId;
      if (p.kind === 'api_key') {
        if (p.projectId !== params.projectId) throw new NotFoundException();
        return { orgId, projectId: params.projectId, role: apiKeyRole(p) };
      }
      const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: orgId } } });
      if (!m) throw new NotFoundException();
      const override = m.role === 'owner' ? null
        : await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: params.projectId, userId: p.id } } });
      // The project override, when there is one, replaces both the organization role and its custom role.
      return { orgId, projectId: params.projectId, role: override?.role ?? m.role, customRoleId: m.role === 'owner' ? null : override ? override.customRoleId : m.customRoleId };
    }

    if (params.orgId && !UUID_RE.test(params.orgId)) throw new NotFoundException();
    const orgId = params.orgId ?? p.orgId;
    if (!orgId) throw new ForbiddenException('No organization selected');
    if (p.support && orgId !== p.orgId) throw new NotFoundException();
    if (p.kind === 'api_key') {
      if (p.orgId !== orgId) throw new NotFoundException();
      return { orgId, projectId: p.projectId, role: apiKeyRole(p) };
    }
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: orgId } } });
    if (!m) throw params.orgId ? new NotFoundException() : new ForbiddenException('Not a member of the current organization');
    return { orgId, role: m.role, customRoleId: m.role === 'owner' ? null : m.customRoleId };
  }
}
