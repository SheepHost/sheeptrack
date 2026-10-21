import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { UsageService, limitsOf, usagePeriod, type UsageMetric } from '../core/usage.service.js';
import { AuthService, normalizeEmail } from '../auth/auth.service.js';
import { MinRole, NoTenant, Public, Tenant } from '../auth/decorators.js';
import { AcceptInvitationDto, AuditQueryDto, CreateOrgDto, InviteDto, RoleDto, UpdateOrgDto } from './dto.js';

const INVITATION_DAYS = 7;
const METRICS: UsageMetric[] = ['events', 'replay_sessions', 'replay_bytes', 'flag_evaluations'];

@ApiTags('organizations')
@Controller('api/v1')
export class OrgsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly usage: UsageService,
    private readonly mailer: MailerService,
    private readonly auth: AuthService,
  ) {}

  @NoTenant()
  @Get('organizations')
  async list(@Tenant() t: TenantStore) {
    const p = t.principal!;
    if (p.kind === 'api_key') return this.prisma.organization.findMany({ where: { id: p.orgId }, select: { id: true, name: true } });
    const ms = await this.prisma.membership.findMany({ where: { userId: p.id }, include: { organization: true }, orderBy: { createdAt: 'asc' } });
    return ms.map((m) => ({ id: m.organizationId, name: m.organization.name, role: m.role }));
  }

  @NoTenant()
  @Post('organizations')
  async create(@Tenant() t: TenantStore, @Body() dto: CreateOrgDto) {
    const p = t.principal!;
    if (config.tenancyMode !== 'multi') throw new ForbiddenException('Single-organization instance');
    if (p.kind !== 'user') throw new ForbiddenException('Sessions only');
    const org = await this.prisma.organization.create({ data: { name: dto.name, memberships: { create: { userId: p.id, role: 'owner' } } } });
    await this.audit.log(org.id, p, 'organization.create', org.id);
    return org;
  }

  @Get('organizations/:orgId')
  get(@Param('orgId') orgId: string) {
    return this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
  }

  @MinRole('admin')
  @Patch('organizations/:orgId')
  async update(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: UpdateOrgDto) {
    const org = await this.prisma.organization.update({ where: { id: orgId }, data: { name: dto.name, settings: dto.settings as object | undefined } });
    await this.audit.log(orgId, t.principal, 'organization.update', orgId, { fields: Object.keys(dto) });
    return org;
  }

  // ---- members ----
  @MinRole('admin')
  @Get('organizations/:orgId/members')
  async members(@Param('orgId') orgId: string) {
    const ms = await this.prisma.membership.findMany({ where: { organizationId: orgId }, include: { user: true }, orderBy: { createdAt: 'asc' } });
    return ms.map((m) => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role, createdAt: m.createdAt }));
  }

  @MinRole('admin')
  @Patch('organizations/:orgId/members/:userId')
  async setRole(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId') userId: string, @Body() dto: RoleDto) {
    const m = await this.member(orgId, userId);
    if ((dto.role === 'owner' || m.role === 'owner') && t.role !== 'owner') throw new ForbiddenException('Only an owner can grant or revoke ownership');
    if (m.role === 'owner' && dto.role !== 'owner') await this.keepAnOwner(orgId);
    const updated = await this.prisma.membership.update({ where: { userId_organizationId: { userId, organizationId: orgId } }, data: { role: dto.role } });
    await this.audit.log(orgId, t.principal, 'member.role', userId, { from: m.role, to: dto.role });
    return updated;
  }

  @MinRole('admin')
  @Delete('organizations/:orgId/members/:userId')
  @HttpCode(204)
  async removeMember(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId') userId: string) {
    const m = await this.member(orgId, userId);
    if (m.role === 'owner') {
      if (t.role !== 'owner') throw new ForbiddenException('Only an owner can remove an owner');
      await this.keepAnOwner(orgId);
    }
    await this.prisma.$transaction([
      this.prisma.projectMember.deleteMany({ where: { organizationId: orgId, userId } }),
      this.prisma.membership.delete({ where: { userId_organizationId: { userId, organizationId: orgId } } }),
    ]);
    await this.audit.log(orgId, t.principal, 'member.remove', userId);
  }

  private async member(orgId: string, userId: string) {
    const m = await this.prisma.membership.findFirst({ where: { organizationId: orgId, userId } });
    if (!m) throw new NotFoundException();
    return m;
  }

  private async keepAnOwner(orgId: string) {
    if ((await this.prisma.membership.count({ where: { organizationId: orgId, role: 'owner' } })) <= 1) {
      throw new HttpException('An organization keeps at least one owner', HttpStatus.CONFLICT);
    }
  }

  // ---- invitations (FR-ORG-08) ----
  @MinRole('admin')
  @Get('organizations/:orgId/invitations')
  invitations(@Param('orgId') orgId: string) {
    return this.prisma.invitation.findMany({
      where: { organizationId: orgId, acceptedAt: null }, orderBy: { createdAt: 'desc' },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });
  }

  @MinRole('admin')
  @Post('organizations/:orgId/invitations')
  async invite(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: InviteDto) {
    if (dto.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can invite an owner');
    const token = randomToken();
    const email = normalizeEmail(dto.email);
    const inv = await this.prisma.invitation.create({
      data: { organizationId: orgId, email, role: dto.role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000), invitedBy: t.principal!.kind === 'user' ? t.principal!.id : null },
      include: { organization: true },
    });
    const link = `${config.publicUrl}/invitations/accept?token=${token}`;
    await this.mailer.send(email, `Invitation to ${inv.organization.name} on SheepTrack`,
      `You have been invited to join "${inv.organization.name}" as ${dto.role}.\n\nAccept within ${INVITATION_DAYS} days: ${link}\n`);
    await this.audit.log(orgId, t.principal, 'invitation.create', inv.id, { email, role: dto.role });
    return { id: inv.id, email, role: inv.role, expiresAt: inv.expiresAt };
  }

  @MinRole('admin')
  @Delete('organizations/:orgId/invitations/:invitationId')
  @HttpCode(204)
  async revokeInvitation(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('invitationId') id: string) {
    const { count } = await this.prisma.invitation.deleteMany({ where: { id, organizationId: orgId, acceptedAt: null } });
    if (!count) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'invitation.revoke', id);
  }

  /** Single-use token. Logged in: joins with the current account (same e-mail). Otherwise creates the account. */
  @Public()
  @Post('invitations/accept')
  @HttpCode(200)
  async accept(@Body() dto: AcceptInvitationDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const inv = await this.prisma.invitation.findUnique({ where: { tokenHash: sha256(dto.token) } });
    if (!inv || inv.acceptedAt || inv.expiresAt < new Date()) throw new NotFoundException('Invitation invalid or expired');
    const session = await this.auth.authenticate(req);
    let userId: string;
    if (session?.kind === 'user') {
      if (!this.auth.csrfOk(req)) throw new ForbiddenException('CSRF token missing or invalid');
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.id } });
      if (user.email !== inv.email) throw new ForbiddenException('This invitation is for another e-mail address');
      userId = user.id;
    } else {
      if (await this.prisma.user.findUnique({ where: { email: inv.email } })) throw new HttpException('Log in first to accept', HttpStatus.UNAUTHORIZED);
      if (!dto.password) throw new HttpException('password is required to create the account', HttpStatus.BAD_REQUEST);
      userId = (await this.prisma.user.create({ data: { email: inv.email, name: dto.name, emailVerifiedAt: new Date(), passwordHash: await this.auth.hashPassword(dto.password) } })).id;
    }
    // Marks the token used atomically: a concurrent second accept updates 0 rows.
    const { count } = await this.prisma.invitation.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
    if (!count) throw new NotFoundException('Invitation invalid or expired');
    await this.prisma.membership.upsert({
      where: { userId_organizationId: { userId, organizationId: inv.organizationId } },
      create: { userId, organizationId: inv.organizationId, role: inv.role }, update: {},
    });
    await this.audit.log(inv.organizationId, `user:${userId}`, 'invitation.accept', inv.id);
    await this.auth.issueSession(res, userId, inv.organizationId);
    return this.auth.me(userId, inv.organizationId);
  }

  // ---- usage & audit ----
  @Get('organizations/:orgId/usage')
  async getUsage(@Param('orgId') orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const usage: Record<string, number> = {};
    for (const m of METRICS) usage[m] = await this.usage.current(orgId, m);
    const projects = await this.prisma.project.count({ where: { organizationId: orgId } });
    return { period: usagePeriod(), usage: { ...usage, projects }, limits: limitsOf(org.plan) };
  }

  @MinRole('admin')
  @Get('organizations/:orgId/audit')
  auditLog(@Param('orgId') orgId: string, @Query() q: AuditQueryDto) {
    const before = q.before ? new Date(q.before) : undefined;
    return this.prisma.withOrg(orgId, (tx) => tx.auditLog.findMany({
      where: { organizationId: orgId, ...(before && !isNaN(+before) ? { ts: { lt: before } } : {}) },
      orderBy: { ts: 'desc' }, take: q.limit ?? 100,
    }));
  }
}

