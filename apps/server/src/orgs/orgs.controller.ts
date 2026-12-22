import { BadGatewayException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, Logger, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { UuidParamPipe } from '../core/uuid-param.js';
import { dailySeries } from '../core/usage-daily.js';
import { UsageService, defaultPlanId, usagePeriod, type UsageMetric } from '../core/usage.service.js';
import { RefusedException } from '../core/refused.exception.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { mailLocale } from '../billing/mail-text.js';
import { ipBucket } from '../ingest/guard.lib.js';
import { invitationMail } from '../auth/account-mail.js';
import { AuthService, normalizeEmail } from '../auth/auth.service.js';
import { MinRole, NoTenant, Public, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { dropMembership, keepAnOwner } from './membership.js';
import { auditPage } from './audit-page.js';
import { revokeAboveRole } from './revocation.js';
import { Restrictions, effectiveRole } from '../auth/restrictions.service.js';
import { AcceptInvitationDto, AuditQueryDto, CreateOrgDto, InviteDto, RoleDto, UpdateOrgDto, type RoleName } from './dto.js';

const INVITATION_DAYS = 7;
/** Per hour: invitations created per organization and per acting user or API key, and organizations created per user. */
const INVITE_PER_ORG_HOUR = 30;
const INVITE_PER_PRINCIPAL_HOUR = 20;
const ORG_CREATE_PER_HOUR = 5;
/** Invitation links read or accepted per client. */
const INVITATION_USE_PER_MINUTE = 30;
/** Dashboard route that consumes the token (`/invitation/:token`). */
export const invitationLink = (token: string) => `${config.publicUrl}/invitation/${encodeURIComponent(token)}`;
const METRICS: UsageMetric[] = ['events', 'replay_sessions', 'replay_bytes', 'flag_evaluations'];

@ApiTags('organizations')
@Controller('api/v1')
export class OrgsController {
  private readonly log = new Logger('Orgs');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly usage: UsageService,
    private readonly mailer: MailerService,
    private readonly auth: AuthService,
    private readonly entitlements: EntitlementsService,
    private readonly restrictions: Restrictions,
  ) {}

  @NoTenant()
  @Get('organizations')
  async list(@Tenant() t: TenantStore) {
    const p = t.principal!;
    if (p.kind === 'api_key') return this.prisma.organization.findMany({ where: { id: p.orgId }, select: { id: true, name: true } });
    const ms = await this.prisma.membership.findMany({ where: { userId: p.id }, include: { organization: true }, orderBy: { createdAt: 'asc' } });
    // Custom role on the organization (module custom_roles), so the dashboard hides what the member cannot do.
    return Promise.all(ms.map(async (m) => {
      const r = await this.restrictions.of(m.organizationId, m.customRoleId);
      return { id: m.organizationId, name: m.organization.name, role: effectiveRole(m.role, r), restriction: Restrictions.view(m.role, r) };
    }));
  }

  @NoTenant()
  @Post('organizations')
  async create(@Tenant() t: TenantStore, @Body() dto: CreateOrgDto) {
    const p = t.principal!;
    if (config.tenancyMode !== 'multi') throw new ForbiddenException('Single-organization instance');
    if (p.kind !== 'user') throw new ForbiddenException('Sessions only');
    this.auth.throttle(`org-create:${p.id}`, ORG_CREATE_PER_HOUR / 3600, ORG_CREATE_PER_HOUR);
    const org = await this.prisma.organization.create({ data: { name: dto.name, planId: await defaultPlanId(this.prisma), memberships: { create: { userId: p.id, role: 'owner' } } }, omit: { aiApiKey: true } });
    await this.audit.log(org.id, p, 'organization.create', org.id);
    return org;
  }

  @NoCapability()
  @Get('organizations/:orgId')
  get(@Param('orgId') orgId: string) {
    // Viewers and read API keys reach this: no Stripe ids, no settings.
    return this.prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { id: true, name: true, status: true, createdAt: true, deletionScheduledAt: true, plan: { select: { id: true, name: true, limits: true, features: true } } },
    });
  }

  @MinRole('admin')
  @Capability('manage_organization')
  @Patch('organizations/:orgId')
  async update(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: UpdateOrgDto) {
    const org = await this.prisma.organization.update({ where: { id: orgId }, data: { name: dto.name, settings: dto.settings as object | undefined }, omit: { aiApiKey: true } }); // the encrypted AI key never leaves the server
    await this.audit.log(orgId, t.principal, 'organization.update', orgId, { fields: Object.keys(dto) });
    return org;
  }

  // ---- members ----
  @NoCapability()
  @MinRole('admin')
  @Get('organizations/:orgId/members')
  async members(@Param('orgId') orgId: string) {
    const ms = await this.prisma.membership.findMany({ where: { organizationId: orgId }, include: { user: true }, orderBy: { createdAt: 'asc' } });
    // customRoleId (module custom_roles): the dashboard names it from the roles list; without the edition it shows the role as unavailable.
    return ms.map((m) => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role, customRoleId: m.customRoleId, createdAt: m.createdAt }));
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Patch('organizations/:orgId/members/:userId')
  async setRole(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId', UuidParamPipe) userId: string, @Body() dto: RoleDto) {
    const m = await this.member(orgId, userId);
    if ((dto.role === 'owner' || m.role === 'owner') && t.role !== 'owner') throw new ForbiddenException('Only an owner can grant or revoke ownership');
    const { updated, revoked } = await this.prisma.$transaction(async (tx) => {
      if (m.role === 'owner' && dto.role !== 'owner') await keepAnOwner(tx, orgId);
      // A built-in role replaces the custom role, if the member had one.
      const updated = await tx.membership.update({ where: { userId_organizationId: { userId, organizationId: orgId } }, data: { role: dto.role, customRoleId: null } });
      // What the new role no longer allows them to create is revoked (see revokeAboveRole).
      return { updated, revoked: await revokeAboveRole(tx, orgId, userId) };
    });
    await this.audit.log(orgId, t.principal, 'member.role', userId, { from: m.role, to: dto.role, ...(m.customRoleId ? { fromCustomRole: m.customRoleId } : {}), revoked });
    return updated;
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Delete('organizations/:orgId/members/:userId')
  @HttpCode(204)
  async removeMember(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId', UuidParamPipe) userId: string) {
    const m = await this.member(orgId, userId);
    if (m.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can remove an owner');
    const revoked = await this.prisma.$transaction(async (tx) => {
      if (m.role === 'owner') await keepAnOwner(tx, orgId);
      return dropMembership(tx, orgId, userId);
    });
    await this.audit.log(orgId, t.principal, 'member.remove', userId, { revokedApiKeys: revoked.apiKeys, revoked });
  }

  /** The caller leaves the organization (any role). The last owner cannot: they hand over ownership or delete the organization first. */
  @NoCapability()
  @MinRole('viewer')
  @Post('organizations/:orgId/leave')
  @HttpCode(204)
  async leave(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Res({ passthrough: true }) res: Response) {
    const p = t.principal!;
    if (p.kind !== 'user' || p.support) throw new ForbiddenException('Sessions only');
    if (config.tenancyMode !== 'multi') throw new ForbiddenException('A single-organization instance has no organization to leave');
    const m = await this.member(orgId, p.id);
    const revoked = await this.prisma.$transaction(async (tx) => {
      if (m.role === 'owner') await keepAnOwner(tx, orgId);
      return dropMembership(tx, orgId, p.id);
    });
    await this.audit.log(orgId, p, 'member.leave', p.id, { revokedApiKeys: revoked.apiKeys });
    // The session may be bound to the organization just left: move it to another one the user still belongs to.
    if (p.orgId === orgId) await this.auth.issueSession(res, p.id, await this.auth.defaultOrg(p.id));
  }

  private async member(orgId: string, userId: string) {
    const m = await this.prisma.membership.findFirst({ where: { organizationId: orgId, userId } });
    if (!m) throw new NotFoundException();
    return m;
  }

  // ---- invitations (FR-ORG-08) ----
  @MinRole('admin')
  @Capability('manage_members')
  @Get('organizations/:orgId/invitations')
  invitations(@Param('orgId') orgId: string) {
    return this.prisma.invitation.findMany({
      where: { organizationId: orgId, acceptedAt: null }, orderBy: { createdAt: 'desc' },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Post('organizations/:orgId/invitations')
  async invite(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: InviteDto) {
    if (dto.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can invite an owner');
    this.auth.throttle(`inv-create:${orgId}`, INVITE_PER_ORG_HOUR / 3600, INVITE_PER_ORG_HOUR);
    this.auth.throttle(`inv-create-by:${t.principal!.id}`, INVITE_PER_PRINCIPAL_HOUR / 3600, INVITE_PER_PRINCIPAL_HOUR);
    const token = randomToken();
    const email = normalizeEmail(dto.email);
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
    if (await this.prisma.membership.findFirst({ where: { organizationId: orgId, user: { email } }, select: { userId: true } })) {
      throw new RefusedException(HttpStatus.CONFLICT, 'already_member', 'This person is already a member of the organization');
    }
    // Enterprise: a member or open invitation per paid seat. The check and the write share one lock, so the last seat is given once.
    // An address that already has an invitation gets that invitation refreshed (new link, new expiry, new role) instead of a second row.
    // An open one holds its seat already, so it is not checked again; an expired one needs a free seat like a new invitation.
    const { inv, undo } = await this.entitlements.withSeat(orgId, {
      alreadyMember: async (tx) => !!(await tx.invitation.findFirst({ where: { organizationId: orgId, email, acceptedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } })),
    }, async (tx) => {
      const [existing, ...older] = await tx.invitation.findMany({ where: { organizationId: orgId, email, acceptedAt: null }, orderBy: { createdAt: 'desc' } });
      if (!existing) {
        const created = await tx.invitation.create({
          data: { organizationId: orgId, email, role: dto.role, tokenHash: sha256(token), expiresAt, invitedBy: t.principal!.kind === 'user' ? t.principal!.id : null },
          include: { organization: true },
        });
        return { inv: created, undo: { remove: true as const } };
      }
      if (older.length) await tx.invitation.deleteMany({ where: { id: { in: older.map((o) => o.id) } } });
      const refreshed = await tx.invitation.update({ where: { id: existing.id }, data: { role: dto.role, tokenHash: sha256(token), expiresAt }, include: { organization: true } });
      return { inv: refreshed, undo: { remove: false as const, tokenHash: existing.tokenHash, expiresAt: existing.expiresAt, role: existing.role } };
    });
    const link = await this.sendInvitation(t, { email, org: inv.organization.name, role: dto.role }, token, async () => {
      // The e-mail did not leave: a new row is removed so it holds no seat; a refreshed one gets its previous link and expiry back.
      if (undo.remove) await this.prisma.withOrg(orgId, (tx) => tx.invitation.deleteMany({ where: { id: inv.id, acceptedAt: null } }));
      else await this.prisma.withOrg(orgId, (tx) => tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { tokenHash: undo.tokenHash, expiresAt: undo.expiresAt, role: undo.role } }));
    });
    await this.audit.log(orgId, t.principal, 'invitation.create', inv.id, { email, role: dto.role });
    return { id: inv.id, email, role: inv.role, expiresAt: inv.expiresAt, ...link };
  }

  /**
   * Sends the invitation. When the mail server refuses, `undo` puts the invitation back as it was and the caller gets a 502.
   * Without a mail server the link goes back to the caller (who may invite), the only way for it to reach the person.
   */
  private async sendInvitation(t: TenantStore, inv: { email: string; org: string; role: RoleName }, token: string, undo: () => Promise<void>): Promise<{ link?: string }> {
    const url = invitationLink(token);
    try {
      const [invitee, inviter] = await Promise.all([
        this.prisma.user.findUnique({ where: { email: inv.email }, select: { language: true } }),
        t.principal!.kind === 'user' ? this.prisma.user.findUnique({ where: { id: t.principal!.id }, select: { name: true, email: true, language: true } }) : null,
      ]);
      const mail = invitationMail({ locale: mailLocale(invitee?.language ?? inviter?.language), org: inv.org, role: inv.role, inviter: inviter ? inviter.name || inviter.email : undefined, url, days: INVITATION_DAYS });
      await this.mailer.send(inv.email, mail.subject, mail.text);
      return this.mailer.configured ? {} : { link: url };
    } catch (e) {
      this.log.error(`invitation mail not sent: ${(e as Error).message}`);
      await undo().catch((err: Error) => this.log.error(`invitation not restored after a mail failure: ${err.message}`));
      throw new BadGatewayException('The invitation e-mail could not be sent; try again later');
    }
  }

  /** New token (the old link stops working) and a fresh expiry, even when the invitation has already expired. */
  @MinRole('admin')
  @Capability('manage_members')
  @Post('organizations/:orgId/invitations/:invitationId/resend')
  @HttpCode(200)
  async resendInvitation(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('invitationId', UuidParamPipe) id: string) {
    this.auth.throttle(`inv-resend:${orgId}`, 10 / 3600, 10);
    this.auth.throttle(`inv-resend:${id}`, 3 / 3600, 3);
    const found = await this.prisma.invitation.findFirst({ where: { id, organizationId: orgId, acceptedAt: null }, include: { organization: true } });
    if (!found) throw new NotFoundException();
    if (found.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can invite an owner');
    const token = randomToken();
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
    // An open invitation holds its seat already; an expired one holds none, so reviving it needs a free seat (402 before any e-mail goes out).
    const count = await this.entitlements.withSeat(orgId, {
      alreadyMember: async (tx) => !!(await tx.invitation.findFirst({ where: { id, organizationId: orgId, acceptedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } })),
    }, async (tx) => (await tx.invitation.updateMany({ where: { id, organizationId: orgId, acceptedAt: null }, data: { tokenHash: sha256(token), expiresAt } })).count);
    if (!count) throw new NotFoundException();
    const link = await this.sendInvitation(t, { email: found.email, org: found.organization.name, role: found.role }, token, async () => {
      await this.prisma.withOrg(orgId, (tx) => tx.invitation.updateMany({ where: { id, acceptedAt: null }, data: { tokenHash: found.tokenHash, expiresAt: found.expiresAt } }));
    });
    await this.audit.log(orgId, t.principal, 'invitation.resend', id, { email: found.email });
    return { id, email: found.email, role: found.role, expiresAt, ...link };
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Delete('organizations/:orgId/invitations/:invitationId')
  @HttpCode(204)
  async revokeInvitation(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('invitationId', UuidParamPipe) id: string) {
    const { count } = await this.prisma.invitation.deleteMany({ where: { id, organizationId: orgId, acceptedAt: null } });
    if (!count) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'invitation.revoke', id);
  }

  /** What the invitation page shows before anything is typed. The token is the secret: a wrong, used up (deleted) or replaced one answers 404. */
  @Public()
  @Get('invitations/:token')
  async invitation(@Param('token') token: string, @Req() req: Request): Promise<{ organization: string; email: string; state: 'open' | 'accepted' | 'expired' }> {
    this.throttleInvitation(req);
    const inv = await this.prisma.invitation.findUnique({ where: { tokenHash: sha256(token) }, select: { email: true, acceptedAt: true, expiresAt: true, organization: { select: { name: true } } } });
    if (!inv) throw new NotFoundException('Invitation invalid or expired');
    return { organization: inv.organization.name, email: inv.email, state: inv.acceptedAt ? 'accepted' : inv.expiresAt < new Date() ? 'expired' : 'open' };
  }

  private throttleInvitation(req: Request) {
    this.auth.throttle(`invitation:${ipBucket(req.ip)}`, INVITATION_USE_PER_MINUTE / 60, INVITATION_USE_PER_MINUTE);
  }

  /** Single-use token. Logged in: joins with the current account (same e-mail). Otherwise creates the account. */
  @Public()
  @Post('invitations/accept')
  @HttpCode(200)
  async accept(@Body() dto: AcceptInvitationDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.throttleInvitation(req);
    const inv = await this.prisma.invitation.findUnique({ where: { tokenHash: sha256(dto.token) } });
    if (!inv || inv.acceptedAt || inv.expiresAt < new Date()) throw new NotFoundException('Invitation invalid or expired');
    const session = await this.auth.authenticate(req);
    let userId: string;
    if (session?.kind === 'user') {
      // A support ("log in as") session is read-only and bounded by its grant: accepting here would turn it into a normal session.
      if (session.support) throw new ForbiddenException('Not available during a support session');
      if (!this.auth.csrfOk(req)) throw new ForbiddenException('CSRF token missing or invalid');
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.id } });
      if (user.email !== inv.email) throw new ForbiddenException('This invitation is for another e-mail address');
      userId = user.id;
      // The invitation holds a seat itself; a seat reduced meanwhile (or taken by another sign-in) refuses it here, before it is used up.
      if (!(await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: inv.organizationId } }, select: { userId: true } }))) {
        await this.entitlements.assertSeatFree(inv.organizationId, { holdsSeat: true });
      }
    } else {
      await this.entitlements.assertSeatFree(inv.organizationId, { holdsSeat: true }); // before the account is created: a refusal leaves nothing behind
      if (await this.prisma.user.findUnique({ where: { email: inv.email } })) throw new HttpException('Log in first to accept', HttpStatus.UNAUTHORIZED);
      await this.auth.assertNoSsoEnforced(inv.email); // no password account under enforced SSO: sign in through SSO, then accept
      if (!dto.password) throw new HttpException('password is required to create the account', HttpStatus.BAD_REQUEST);
      userId = (await this.prisma.user.create({ data: { email: inv.email, name: dto.name, language: dto.language, emailVerifiedAt: new Date(), passwordHash: await this.auth.hashPassword(dto.password) } })).id;
    }
    // Seat check, token use and membership in one transaction under the billing lock: a seat taken or removed meanwhile is seen here.
    // The token is marked used atomically: a concurrent second accept updates 0 rows.
    const isMember = async (tx: Tx) => !!(await tx.membership.findUnique({ where: { userId_organizationId: { userId, organizationId: inv.organizationId } }, select: { userId: true } }));
    await this.entitlements.withSeat(inv.organizationId, { holdsSeat: true, alreadyMember: isMember }, async (tx) => {
      const { count } = await tx.invitation.updateMany({ where: { id: inv.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
      if (!count) throw new NotFoundException('Invitation invalid or expired');
      await tx.membership.upsert({
        where: { userId_organizationId: { userId, organizationId: inv.organizationId } },
        create: { userId, organizationId: inv.organizationId, role: inv.role }, update: {},
      });
    });
    await this.audit.log(inv.organizationId, `user:${userId}`, 'invitation.accept', inv.id);
    await this.auth.issueSession(res, userId, inv.organizationId);
    return this.auth.me(userId, inv.organizationId);
  }

  // ---- usage & audit ----
  @NoCapability()
  @Get('organizations/:orgId/usage')
  async getUsage(@Param('orgId') orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const usage: Record<string, number> = {};
    for (const m of METRICS) usage[m] = await this.usage.current(orgId, m);
    const projects = await this.prisma.project.count({ where: { organizationId: orgId } });
    return { period: usagePeriod(), usage: { ...usage, projects }, limits: await this.entitlements.limitsFor(org), daily: await dailySeries(this.prisma, orgId) };
  }

  @MinRole('admin')
  @Capability('manage_organization')
  @Get('organizations/:orgId/audit')
  @ApiOperation({ summary: 'Audit log, newest first. More pages are announced by the X-Next-Cursor header' })
  @ApiResponse({ status: 200, headers: { 'X-Next-Cursor': { description: 'Present when older entries follow: pass it as `cursor`. Absent on the last page.', schema: { type: 'string' } } } })
  async auditLog(@Param('orgId') orgId: string, @Query() q: AuditQueryDto, @Res({ passthrough: true }) res: Response) {
    const { items, nextCursor } = await auditPage(this.prisma, orgId, q);
    if (nextCursor) res.setHeader('X-Next-Cursor', nextCursor); // the body stays an array: existing clients keep working
    return items;
  }
}

