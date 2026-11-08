import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Role } from '../generated/prisma/enums.js';
import { PrismaService } from '../core/prisma.service.js';
import { TenantContext, type Principal } from '../core/tenant-context.js';
import { AuthService } from './auth.service.js';
import { IS_PUBLIC, MIN_ROLE, NO_TENANT, ROLE_RANK, SCOPE } from './decorators.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** API keys act at most as a member (write scope) and never reach admin routes. */
const apiKeyRole = (p: Principal): Role => (p.scopes?.includes('write') ? 'member' : 'viewer');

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
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService, private readonly prisma: PrismaService) {}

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
    if (meta<boolean>(NO_TENANT)) return true;

    const tenant = await this.resolve(principal, (req.params ?? {}) as Record<string, string>);
    if (principal.kind === 'api_key') {
      const scope = meta<string>(SCOPE) ?? (read ? 'read' : 'write');
      if (!principal.scopes?.includes(scope)) throw new ForbiddenException(`API key lacks scope "${scope}"`);
    }
    const min = meta<Role>(MIN_ROLE) ?? (read ? 'viewer' : 'member');
    if (ROLE_RANK[tenant.role] < ROLE_RANK[min]) throw new ForbiddenException('Insufficient role');
    TenantContext.set(tenant);
    return true;
  }

  private async resolve(p: Principal, params: Record<string, string>): Promise<{ orgId: string; projectId?: string; role: Role }> {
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
      return { orgId, projectId: params.projectId, role: override?.role ?? m.role };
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
    return { orgId, role: m.role };
  }
}
