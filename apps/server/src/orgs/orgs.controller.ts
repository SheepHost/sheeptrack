import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { UsageService, defaultPlanId, usagePeriod, type UsageMetric } from '../core/usage.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { AuthService, normalizeEmail } from '../auth/auth.service.js';
import { MinRole, NoTenant, Public, Tenant } from '../auth/decorators.js';
import { dropMembership, keepAnOwner } from './membership.js';
import { revokeAboveRole } from './revocation.js';
import { AcceptInvitationDto, AuditQueryDto, CreateOrgDto, InviteDto, RoleDto, UpdateOrgDto } from './dto.js';

const INVITATION_DAYS = 7;
/** Per hour: invitations created per organization and per acting user or API key, and organizations created per user. */
const INVITE_PER_ORG_HOUR = 30;
const INVITE_PER_PRINCIPAL_HOUR = 20;
const ORG_CREATE_PER_HOUR = 5;
/** Dashboard route that consumes the token (`/invitation/:token`). */
export const invitationLink = (token: string) => `${config.publicUrl}/invitation/${encodeURIComponent(token)}`;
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
    private readonly entitlements: EntitlementsService,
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
    this.auth.throttle(`org-create:${p.id}`, ORG_CREATE_PER_HOUR / 3600, ORG_CREATE_PER_HOUR);
    const org = await this.prisma.organization.create({ data: { name: dto.name, planId: await defaultPlanId(this.prisma), memberships: { create: { userId: p.id, role: 'owner' } } }, omit: { aiApiKey: true } });
    await this.audit.log(org.id, p, 'organization.create', org.id);
    return org;
  }

  @Get('organizations/:orgId')
  get(@Param('orgId') orgId: string) {
    // Viewers and read API keys reach this: no Stripe ids, no settings.
    return this.prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { id: true, name: true, status: true, createdAt: true, deletionScheduledAt: true, plan: { select: { id: true, name: true, limits: true, features: true } } },
    });
  }

  @MinRole('admin')
  @Patch('organizations/:orgId')
  async update(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: UpdateOrgDto) {
    const org = await this.prisma.organization.update({ where: { id: orgId }, data: { name: dto.name, settings: dto.settings as object | undefined }, omit: { aiApiKey: true } }); // the encrypted AI key never leaves the server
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
    const { updated, revoked } = await this.prisma.$transaction(async (tx) => {
      if (m.role === 'owner' && dto.role !== 'owner') await keepAnOwner(tx, orgId);
      const updated = await tx.membership.update({ where: { userId_organizationId: { userId, organizationId: orgId } }, data: { role: dto.role } });
      // What the new role no longer allows them to create is revoked (see revokeAboveRole).
      return { updated, revoked: await revokeAboveRole(tx, orgId, userId) };
    });
    await this.audit.log(orgId, t.principal, 'member.role', userId, { from: m.role, to: dto.role, revoked });
    return updated;
  }

  @MinRole('admin')
  @Delete('organizations/:orgId/members/:userId')
  @HttpCode(204)
  async removeMember(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('userId') userId: string) {
    const m = await this.member(orgId, userId);
    if (m.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can remove an owner');
    const revoked = await this.prisma.$transaction(async (tx) => {
      if (m.role === 'owner') await keepAnOwner(tx, orgId);
      return dropMembership(tx, orgId, userId);
    });
    await this.audit.log(orgId, t.principal, 'member.remove', userId, { revokedApiKeys: revoked.apiKeys, revoked });
  }

  /** The caller leaves the organization (any role). The last owner cannot: they hand over ownership or delete the organization first. */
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
    this.auth.throttle(`inv-create:${orgId}`, INVITE_PER_ORG_HOUR / 3600, INVITE_PER_ORG_HOUR);
    this.auth.throttle(`inv-create-by:${t.principal!.id}`, INVITE_PER_PRINCIPAL_HOUR / 3600, INVITE_PER_PRINCIPAL_HOUR);
    const token = randomToken();
    const email = normalizeEmail(dto.email);
    // Enterprise: a member or open invitation per paid seat. The check and the insert share one lock, so the last seat is given once.
    const inv = await this.entitlements.withSeat(orgId, {}, (tx) => tx.invitation.create({
      data: { organizationId: orgId, email, role: dto.role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000), invitedBy: t.principal!.kind === 'user' ? t.principal!.id : null },
      include: { organization: true },
    }));
    await this.sendInvitation(email, inv.organization.name, dto.role, token);
    await this.audit.log(orgId, t.principal, 'invitation.create', inv.id, { email, role: dto.role });
    return { id: inv.id, email, role: inv.role, expiresAt: inv.expiresAt };
  }

  private sendInvitation(email: string, orgName: string, role: string, token: string) {
    return this.mailer.send(email, `Invitation to ${orgName} on SheepTrack`,
      `You have been invited to join "${orgName}" as ${role}.\n\nAccept within ${INVITATION_DAYS} days: ${invitationLink(token)}\n`);
  }

  /** New token (the old link stops working) and a fresh expiry, even when the invitation has already expired. */
  @MinRole('admin')
  @Post('organizations/:orgId/invitations/:invitationId/resend')
  @HttpCode(200)
  async resendInvitation(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('invitationId') id: string) {
    this.auth.throttle(`inv-resend:${orgId}`, 10 / 3600, 10);
    this.auth.throttle(`inv-resend:${id}`, 3 / 3600, 3);
    const found = await this.prisma.invitation.findFirst({ where: { id, organizationId: orgId, acceptedAt: null }, include: { organization: true } });
    if (!found) throw new NotFoundException();
    if (found.role === 'owner' && t.role !== 'owner') throw new ForbiddenException('Only an owner can invite an owner');
    const token = randomToken();
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
    const { count } = await this.prisma.invitation.updateMany({ where: { id, organizationId: orgId, acceptedAt: null }, data: { tokenHash: sha256(token), expiresAt } });
    if (!count) throw new NotFoundException();
    await this.sendInvitation(found.email, found.organization.name, found.role, token);
    await this.audit.log(orgId, t.principal, 'invitation.resend', id, { email: found.email });
    return { id, email: found.email, role: found.role, expiresAt };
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
      userId = (await this.prisma.user.create({ data: { email: inv.email, name: dto.name, emailVerifiedAt: new Date(), passwordHash: await this.auth.hashPassword(dto.password) } })).id;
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
  @Get('organizations/:orgId/usage')
  async getUsage(@Param('orgId') orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const usage: Record<string, number> = {};
    for (const m of METRICS) usage[m] = await this.usage.current(orgId, m);
    const projects = await this.prisma.project.count({ where: { organizationId: orgId } });
    return { period: usagePeriod(), usage: { ...usage, projects }, limits: await this.entitlements.limitsFor(org), daily: await this.dailyUsage(orgId) };
  }

  /**
   * Per-day counters of the current UTC month up to today, recomputed from stored data (same sources as the nightly metering).
   * shortcut: flag_evaluations are only counted in org_usage per month, so the daily series is 0; `projects` = created that day.
   * Revisit (store a per-day flag_evaluations counter) when the usage page charts flag evaluations per day or they are billed per day.
   */
  private async dailyUsage(orgId: string) {
    const from = new Date(`${usagePeriod()}-01T00:00:00Z`);
    const now = new Date();
    const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    type Row = { d: string; n: bigint | null };
    const [events, sessions, bytes, projects] = await this.prisma.withOrg(orgId, async (tx) => [
      await tx.$queryRaw<Row[]>`SELECT to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM events WHERE organization_id = ${orgId}::uuid AND received_at >= ${from} AND received_at < ${to} GROUP BY 1`,
      // A replay session counts on the day of its first chunk. replay_chunks has no index starting with organization_id (primary key
      // (project_id, session_id, seq), indexes (project_id, created_at) and (project_id, s3_key)), so the `project_id IN (the organization's
      // projects)` predicate is what lets (project_id, created_at) serve the month range; organization_id stays for row-level security.
      // Then keep the sessions with no earlier chunk (primary-key prefix lookup): the whole history is never aggregated. Not checked with EXPLAIN.
      await tx.$queryRaw<Row[]>`SELECT to_char(s.m AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM (
        SELECT project_id, session_id, min(created_at) AS m FROM replay_chunks
        WHERE organization_id = ${orgId}::uuid AND project_id IN (SELECT id FROM projects WHERE organization_id = ${orgId}::uuid)
          AND created_at >= ${from} AND created_at < ${to} GROUP BY project_id, session_id) s
        WHERE NOT EXISTS (SELECT 1 FROM replay_chunks o WHERE o.organization_id = ${orgId}::uuid AND o.project_id = s.project_id AND o.session_id = s.session_id AND o.created_at < ${from})
        GROUP BY 1`,
      await tx.$queryRaw<Row[]>`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, sum(bytes) AS n FROM replay_chunks WHERE organization_id = ${orgId}::uuid AND project_id IN (SELECT id FROM projects WHERE organization_id = ${orgId}::uuid) AND created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
      await tx.$queryRaw<Row[]>`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM projects WHERE organization_id = ${orgId}::uuid AND created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
    ]);
    const at = (rows: Row[], day: string) => Number(rows.find((r) => r.d === day)?.n ?? 0);
    const daily = [];
    for (let t = from.getTime(); t < to.getTime(); t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      daily.push({ day, events: at(events, day), replay_sessions: at(sessions, day), replay_bytes: at(bytes, day), flag_evaluations: 0, projects: at(projects, day) });
    }
    return daily;
  }

  @MinRole('admin')
  @Get('organizations/:orgId/audit')
  auditLog(@Param('orgId') orgId: string, @Query() q: AuditQueryDto) {
    const before = q.before ? new Date(q.before) : undefined;
    return this.prisma.withOrg(orgId, (tx) => tx.auditLog.findMany({
      where: { organizationId: orgId, ...(before && !Number.isNaN(+before) ? { ts: { lt: before } } : {}) },
      orderBy: { ts: 'desc' }, take: q.limit ?? 100,
    }));
  }
}

