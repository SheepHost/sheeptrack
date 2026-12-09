import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ipBucket } from '../ingest/guard.lib.js';
import { ROLE_RANK } from '../auth/decorators.js';
import { Interval } from '@nestjs/schedule';
import type { Request } from 'express';
import type { ShareLink } from '../generated/prisma/client.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { PrismaService } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { TenantStore } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import type { CreateShareLinkDto } from './dto.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;
const DAY = 86_400_000;

const view = (l: ShareLink) => ({
  id: l.id, targetKind: l.targetKind, targetId: l.targetId, createdAt: l.createdAt, expiresAt: l.expiresAt, revokedAt: l.revokedAt,
  status: l.revokedAt ? 'revoked' : l.expiresAt && l.expiresAt <= new Date() ? 'expired' : 'active',
});

@Injectable()
export class ShareLinksService {
  private readonly limiter = new RateLimiter();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Interval(60_000)
  sweep() {
    this.limiter.sweep();
  }

  // ---------- administration ----------
  /** The token is returned once; only its sha256 is stored. */
  async create(t: TenantStore, projectId: string, dto: CreateShareLinkDto) {
    if (dto.targetKind === 'replay') {
      const found = await this.prisma.tenant((tx) => tx.session.findUnique({ where: { projectId_id: { projectId, id: dto.targetId! } }, select: { id: true } }));
      if (!found) throw new NotFoundException('Session not found');
    } else if (dto.targetId) {
      throw new BadRequestException('A project link has no targetId');
    } else if (ROLE_RANK[t.role ?? 'viewer'] < ROLE_RANK.admin) {
      throw new ForbiddenException('Only an admin can share the whole project'); // every session, for up to 90 days
    }
    const token = randomToken(32);
    const row = await this.prisma.shareLink.create({
      data: {
        organizationId: t.orgId!, projectId, tokenHash: sha256(token), targetKind: dto.targetKind, targetId: dto.targetKind === 'replay' ? dto.targetId : null,
        expiresAt: new Date(Date.now() + (dto.expiresInDays ?? 7) * DAY), createdBy: t.principal?.kind === 'user' ? t.principal.id : null,
      },
    });
    await this.audit.log(t.orgId!, t.principal, 'share_link.create', row.id, { targetKind: row.targetKind, targetId: row.targetId, expiresAt: row.expiresAt });
    return { ...view(row), token, url: `${config.publicUrl}/share/${token}` };
  }

  /** `mine` tells the caller which links they created, so the dashboard offers the revoke button only where it will work. */
  async list(t: TenantStore, projectId: string) {
    const me = t.principal?.kind === 'user' ? t.principal.id : null;
    return (await this.prisma.shareLink.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: 500 }))
      .map((l) => ({ ...view(l), mine: !!me && l.createdBy === me }));
  }

  async revoke(t: TenantStore, projectId: string, id: string) {
    const link = await this.prisma.shareLink.findFirst({ where: { id, projectId, revokedAt: null }, select: { createdBy: true } });
    if (!link) throw new NotFoundException();
    // A member revokes the links they made; revoking someone else's link takes an admin.
    // API keys passed their write scope already and have no personal links, so only people are checked.
    const mine = t.principal?.kind !== 'user' || link.createdBy === t.principal.id;
    if (!mine && ROLE_RANK[t.role ?? 'viewer'] < ROLE_RANK.admin) throw new ForbiddenException('Only an admin can revoke a link created by someone else');
    const { count } = await this.prisma.shareLink.updateMany({ where: { id, projectId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new NotFoundException();
    await this.audit.log(t.orgId!, t.principal, 'share_link.revoke', id);
  }

  // ---------- public access ----------
  /**
   * Resolves a token to its link: revoked, expired and unknown tokens are all the same 404. Rate limited per IP, with a
   * much smaller budget for failures (token guessing).
   */
  async resolve(req: Request, token: string): Promise<ShareLink> {
    const wait = this.limiter.take(`ok:${ipBucket(req.ip)}`, 30, 120);
    if (wait) throw new TooManyRequestsException(wait);
    const link = TOKEN_RE.test(token) ? await this.prisma.shareLink.findUnique({ where: { tokenHash: sha256(token) } }) : null;
    if (!link || link.revokedAt || (link.expiresAt && link.expiresAt <= new Date())) {
      const failWait = this.limiter.take(`bad:${ipBucket(req.ip)}`, 0.2, 10);
      if (failWait) throw new TooManyRequestsException(failWait);
      throw new NotFoundException();
    }
    return link;
  }

  /** A replay link opens only its session; a project link, any session of the project. */
  static allows(link: ShareLink, sessionId: string): boolean {
    return link.targetKind === 'project' || link.targetId === sessionId;
  }
}
