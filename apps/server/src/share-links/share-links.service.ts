import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ipBucket } from '../ingest/guard.lib.js';
import { ROLE_RANK } from '../auth/decorators.js';
import { Interval } from '@nestjs/schedule';
import type { Request } from 'express';
import type { ShareLink } from '../generated/prisma/client.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { hashPassword, verifyPassword } from '../core/password.js';
import { PrismaService } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { TenantStore } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import type { CreateShareLinkDto } from './dto.js';
import { UNLOCK_HEADER, signGrant, verifyGrant } from './unlock.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;
const DAY = 86_400_000;
/** Password tries per link and window, whoever makes them: counted in the database, so parallel requests and replicas share it. */
export const UNLOCK_TRIES = 10;
export const UNLOCK_WINDOW_MS = 15 * 60_000;

const view = (l: ShareLink) => ({
  id: l.id, targetKind: l.targetKind, targetId: l.targetId, createdAt: l.createdAt, expiresAt: l.expiresAt, revokedAt: l.revokedAt,
  status: l.revokedAt ? 'revoked' : l.expiresAt && l.expiresAt <= new Date() ? 'expired' : 'active',
  // Whether a password is asked; the hash itself never leaves the server.
  hasPassword: l.passwordHash !== null,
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
    const passwordHash = dto.password ? await hashPassword(dto.password) : null;
    const row = await this.prisma.shareLink.create({
      data: {
        passwordHash,
        organizationId: t.orgId!, projectId, tokenHash: sha256(token), targetKind: dto.targetKind, targetId: dto.targetKind === 'replay' ? dto.targetId : null,
        expiresAt: new Date(Date.now() + (dto.expiresInDays ?? 7) * DAY), createdBy: t.principal?.kind === 'user' ? t.principal.id : null,
      },
    });
    await this.audit.log(t.orgId!, t.principal, 'share_link.create', row.id, { targetKind: row.targetKind, targetId: row.targetId, expiresAt: row.expiresAt, hasPassword: passwordHash !== null });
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

  /**
   * The password gate, run by every public route after {@link resolve}: a link with a password shows nothing (not even its kind, project or
   * expiry) without a valid grant from {@link unlock}. Links without a password are open, as before.
   */
  assertUnlocked(req: Request, link: ShareLink): void {
    if (link.passwordHash && !verifyGrant(req.header(UNLOCK_HEADER), link.id, link.passwordHash)) {
      throw new UnauthorizedException({ statusCode: 401, error: 'password_required', message: 'This link is protected by a password' });
    }
  }

  /**
   * Checks the password of a link and returns a grant for the X-Share-Unlock header. The try is counted before the check (atomically, in the
   * database): past UNLOCK_TRIES in the window every try is refused, the right password too, so parallel guesses cannot slip through. A wrong
   * password also spends the per-IP failure budget shared with token guessing. One answer for every wrong password.
   */
  async unlock(req: Request, token: string, password: string): Promise<{ grant: string; expiresAt: Date }> {
    const link = await this.resolve(req, token);
    if (!link.passwordHash) throw new BadRequestException({ statusCode: 400, error: 'no_password', message: 'This link has no password' });
    const windowStart = new Date(Date.now() - UNLOCK_WINDOW_MS);
    const [tries] = await this.prisma.$queryRaw<{ unlock_attempts: number; unlock_window_at: Date }[]>`
      UPDATE share_links SET
        unlock_attempts = CASE WHEN unlock_window_at IS NULL OR unlock_window_at <= ${windowStart} THEN 1 ELSE unlock_attempts + 1 END,
        unlock_window_at = CASE WHEN unlock_window_at IS NULL OR unlock_window_at <= ${windowStart} THEN now() ELSE unlock_window_at END
      WHERE id = ${link.id}::uuid AND revoked_at IS NULL
      RETURNING unlock_attempts, unlock_window_at`;
    if (!tries) throw new NotFoundException(); // revoked meanwhile
    if (tries.unlock_attempts > UNLOCK_TRIES) {
      const wait = Math.max(1, Math.ceil((tries.unlock_window_at.getTime() + UNLOCK_WINDOW_MS - Date.now()) / 1000));
      throw new TooManyRequestsException(wait, `Too many tries for this link: try again in ${Math.ceil(wait / 60)} min`);
    }
    if (!(await verifyPassword(link.passwordHash, password))) {
      const failWait = this.limiter.take(`bad:${ipBucket(req.ip)}`, 0.2, 10);
      if (failWait) throw new TooManyRequestsException(failWait);
      throw new UnauthorizedException({ statusCode: 401, error: 'wrong_password', message: 'Wrong password' });
    }
    return signGrant(link.id, link.passwordHash, link.expiresAt);
  }

  /** A replay link opens only its session; a project link, any session of the project. */
  static allows(link: ShareLink, sessionId: string): boolean {
    return link.targetKind === 'project' || link.targetId === sessionId;
  }
}
