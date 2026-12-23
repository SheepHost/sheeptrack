import { BadRequestException, Body, Controller, Logger, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Optional, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { PrismaService } from '../core/prisma.service.js';
import { UuidParamPipe } from '../core/uuid-param.js';
import { Prisma } from '../generated/prisma/client.js';
import type { TenantStore } from '../core/tenant-context.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { MinRole, Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { IngestService } from '../ingest/ingest.service.js';
import { CUSTOM_HOSTS, type CustomHosts } from '../modules/custom-hosts.js';
import { PurgeService } from '../retention/purge.service.js';
import { revokeAboveRole } from '../orgs/revocation.js';
import { Restrictions, effectiveRole } from '../auth/restrictions.service.js';
import { EXEMPT_MAX_EVENTS_DAYS, defaultContent, exemptOn } from '../consent/consent.lib.js';
import { LegalService } from '../legal/legal.service.js';
import { CreateApiKeyDto, CreateProjectDto, ProjectRoleDto, RotatePublicKeyDto, UpdateProjectDto } from './dto.js';

/** Columns written from the DTO: a JSON column is emptied with DbNull, `null` alone is refused by Prisma. */
const jsonFields = (d: UpdateProjectDto) => ({
  settings: d.settings as object | undefined,
  revenue: d.revenue === undefined ? undefined : d.revenue === null ? Prisma.DbNull : { ...d.revenue } as object,
});

const keySelect = { id: true, name: true, prefix: true, scopes: true, createdAt: true, lastUsedAt: true, revokedAt: true } as const;

@ApiTags('projects')
@Resource('project') // keys only reach the read routes (list, settings, snippet): the others need an admin
@Controller('api/v1/projects')
export class ProjectsController {
  private readonly log = new Logger('Projects');

  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly purge: PurgeService, private readonly ingest: IngestService, private readonly entitlements: EntitlementsService,
    private readonly restrictions: Restrictions, private readonly legal: LegalService,
    @Optional() @Inject(CUSTOM_HOSTS) private readonly customHosts?: CustomHosts,
  ) {}

  /** The DTO checks the shape with Intl; PostgreSQL has the last word, since it is the one that runs `AT TIME ZONE` (its tzdata can differ from the runtime's). */
  private async assertTimeZone(tz: string | undefined) {
    if (tz === undefined) return;
    const [row] = await this.prisma.$queryRaw<{ ok: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE lower(name) = lower(${tz}::text)) AS ok`;
    if (!row?.ok) throw new BadRequestException('timezone must be an IANA time zone such as Europe/Paris or UTC');
  }

  @NoCapability()
  @Get()
  async list(@Tenant() t: TenantStore) {
    // API keys only ever see their own project.
    const rows = await this.prisma.project.findMany({ where: { organizationId: t.orgId, ...(t.projectId ? { id: t.projectId } : {}) }, orderBy: { createdAt: 'asc' } });
    // Effective role per project (project override, as the guard applies it), so the dashboard shows only allowed actions.
    const p = t.principal!;
    if (p.kind !== 'user') return rows.map((r) => ({ ...r, role: t.role, restriction: Restrictions.view(t.role!, t.restriction ?? null) }));
    // The guard lowered t.role to the organization's custom role: start again from the membership, as the guard does per project.
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: t.orgId! } }, select: { role: true, customRoleId: true } });
    const overrides = m && m.role !== 'owner'
      ? await this.prisma.projectMember.findMany({ where: { userId: p.id, projectId: { in: rows.map((r) => r.id) } }, select: { projectId: true, role: true, customRoleId: true } })
      : [];
    return Promise.all(rows.map(async (r) => {
      const a = overrides.find((o) => o.projectId === r.id) ?? m ?? { role: t.role!, customRoleId: null };
      const restriction = a.role === 'owner' ? null : await this.restrictions.of(t.orgId!, a.customRoleId);
      return { ...r, role: effectiveRole(a.role, restriction), restriction: Restrictions.view(a.role, restriction) };
    }));
  }

  @MinRole('admin')
  @Capability('manage_project')
  @Post()
  async create(@Tenant() t: TenantStore, @Body() dto: CreateProjectDto) {
    await this.assertTimeZone(dto.timezone);
    const project = await this.prisma.$transaction(async (tx) => {
      // Serializes concurrent creations so the plan limit is not overshot (count then insert).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.projects:${t.orgId}`}))`;
      const org = await tx.organization.findUniqueOrThrow({ where: { id: t.orgId }, include: { plan: true } });
      // Hosted offer: the cap of the plan (PLAN_PROJECTS); self-hosted: no cap (EntitlementsService decides). Projects already above the
      // cap (after a move to a smaller plan) are never touched: only a new one is refused.
      const max = (await this.entitlements.limitsFor(org)).projects;
      if (max != null && (await tx.project.count({ where: { organizationId: t.orgId } })) >= max) {
        throw new TooManyRequestsException(3600, this.entitlements.hosted ? `Project limit reached (${max}): choose a larger plan from the billing page` : 'Project limit of the plan reached'); // FR-ORG-06
      }
      // consent_configs and dpa_acceptances are under RLS: the transaction needs the organization first.
      await tx.$executeRaw`SELECT set_config('app.org_id', ${t.orgId!}, true)`;
      await this.legal.assertFirstProjectAllowed(tx, t.orgId!);
      const created = await tx.project.create({
        data: { ...dto, ...jsonFields(dto), organizationId: t.orgId!, publicKey: `pk_${randomToken(18)}` },
      });
      // A new project starts with the CNIL-aligned consent banner already published (version 1): it can be edited afterwards, and a visitor
      // is never tracked beyond the strictly necessary before choosing.
      const c = defaultContent();
      await tx.consentConfig.create({
        data: {
          projectId: created.id, organizationId: t.orgId!, version: 1, publishedAt: new Date(),
          categories: c.categories as unknown as Prisma.InputJsonValue, texts: c.texts as unknown as Prisma.InputJsonValue, settings: c.settings as unknown as Prisma.InputJsonValue,
        },
      });
      return created;
    });
    await this.audit.log(t.orgId!, t.principal, 'project.create', project.id, { name: project.name });
    return project;
  }

  /**
   * Exempt measurement keeps events 760 days at most (turning it on above that is refused too, see ConsentService.publish). Only a longer duration than the one saved is refused: the same value sent again (a
   * form that saves every field) or a shorter one that is still above the limit goes through, and nothing already stored is shortened.
   */
  private async assertExemptRetention(id: string, days: number | undefined) {
    if (days === undefined || days <= EXEMPT_MAX_EVENTS_DAYS) return;
    const { retentionEventsDays } = await this.prisma.project.findUniqueOrThrow({ where: { id }, select: { retentionEventsDays: true } });
    if (days <= retentionEventsDays) return;
    const row = await this.prisma.tenant((tx) => tx.consentConfig.findFirst({ where: { projectId: id, publishedAt: { not: null } }, orderBy: { version: 'desc' }, select: { settings: true } }));
    if (exemptOn(row)) throw new BadRequestException(`retentionEventsDays: exempt measurement is on, so events are kept ${EXEMPT_MAX_EVENTS_DAYS} days at most`);
  }

  @NoCapability()
  @Get(':projectId')
  get(@Param('projectId') id: string) {
    return this.prisma.project.findUniqueOrThrow({ where: { id } });
  }

  @MinRole('admin')
  @Capability('manage_project')
  @Patch(':projectId')
  async update(@Tenant() t: TenantStore, @Param('projectId') id: string, @Body() dto: UpdateProjectDto) {
    await this.assertTimeZone(dto.timezone);
    await this.assertExemptRetention(id, dto.retentionEventsDays);
    const project = await this.prisma.project.update({ where: { id }, data: { ...dto, ...jsonFields(dto) } });
    // The ingestion front door caches the key's project for 30 s: an origin just added (or removed) must count at once, not after a refused install check.
    this.ingest.forgetKeys(project.publicKey, project.previousPublicKey);
    this.ingest.invalidate(id);
    await this.audit.log(t.orgId!, t.principal, 'project.update', id, { fields: Object.keys(dto) });
    return project;
  }

  /** Deletes the project and its rows (FK cascade + events, which have no FK), then its S3 prefix (the daily reconciliation catches a failure here). */
  @MinRole('admin')
  @Capability('manage_project')
  @Delete(':projectId')
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') id: string) {
    const keys = await this.prisma.project.findUniqueOrThrow({ where: { id }, select: { publicKey: true, previousPublicKey: true } });
    await this.prisma.deleteBatched(t.orgId!, 'events', 'project_id, ts, id', Prisma.sql`project_id = ${id}::uuid`);
    await this.prisma.withOrg(t.orgId!, async (tx) => {
      await tx.$executeRaw`DELETE FROM events WHERE project_id = ${id}::uuid`; // the few ingested while the batches ran
      await tx.project.delete({ where: { id } }); // the cascade (sessions, persons, ...) can take a while on a big project
    }, { timeout: 600_000 });
    // The ingestion front door caches the key's project for 30 s: the deleted project's keys (current and overlap) must stop working now.
    this.ingest.forgetKeys(keys.publicKey, keys.previousPublicKey);
    this.ingest.invalidate(id);
    await this.purge.deleteProjectBlobs(t.orgId!, id).catch((err) => this.log.error(`S3 cleanup of project ${id} failed, left to reconciliation: ${(err as Error).message}`));
    await this.audit.log(t.orgId!, t.principal, 'project.delete', id);
  }

  /**
   * Replaces the pk_ key. The old one keeps working for `overlapDays` (SDKs in the field need time to redeploy);
   * rotating again drops the previous overlap key immediately.
   */
  @MinRole('admin')
  @Capability('manage_project')
  @Post(':projectId/rotate-public-key')
  @HttpCode(200)
  async rotatePublicKey(@Tenant() t: TenantStore, @Param('projectId') id: string, @Body() dto: RotatePublicKeyDto) {
    const old = await this.prisma.project.findUniqueOrThrow({ where: { id }, select: { publicKey: true, previousPublicKey: true } });
    const days = dto.overlapDays ?? 7;
    const project = await this.prisma.project.update({
      where: { id },
      data: { publicKey: `pk_${randomToken(18)}`, previousPublicKey: days ? old.publicKey : null, previousKeyExpiresAt: days ? new Date(Date.now() + days * 86_400_000) : null },
    });
    // The ingestion front door caches the key's project for 30 s: the dropped key (and the old overlap key) must not outlive the rotation.
    this.ingest.forgetKeys(old.publicKey, old.previousPublicKey, project.publicKey);
    await this.audit.log(t.orgId!, t.principal, 'project.public_key.rotate', id, { overlapDays: days });
    return { publicKey: project.publicKey, previousPublicKey: project.previousPublicKey, previousKeyExpiresAt: project.previousKeyExpiresAt };
  }

  /** Ends the overlap of a rotated public key now: the previous pk_ key stops being accepted. */
  @MinRole('admin')
  @Capability('manage_project')
  @Delete(':projectId/previous-public-key')
  @HttpCode(204)
  async dropPreviousPublicKey(@Tenant() t: TenantStore, @Param('projectId') id: string) {
    const old = await this.prisma.project.findUniqueOrThrow({ where: { id }, select: { previousPublicKey: true } });
    if (!old.previousPublicKey) return;
    await this.prisma.project.update({ where: { id }, data: { previousPublicKey: null, previousKeyExpiresAt: null } });
    this.ingest.forgetKeys(old.previousPublicKey);
    await this.audit.log(t.orgId!, t.principal, 'project.public_key.drop_previous', id);
  }

  @NoCapability()
  @Get(':projectId/snippet')
  async snippet(@Param('projectId') id: string) {
    const { publicKey } = await this.prisma.project.findUniqueOrThrow({ where: { id }, select: { publicKey: true } });
    // An active custom tracking domain (module custom_domain) replaces the instance URL in the SDK snippet; the rest (llms.txt, dashboard) stays on the instance.
    const host = (await this.customHosts?.activeHostFor(id)) ?? config.publicUrl;
    return {
      publicKey,
      host,
      instanceHost: config.publicUrl,
      script: `<script src="${host}/sdk/sheeptrack.js" data-key="${publicKey}" data-host="${host}" defer></script>`,
      npm: `npm install @sheeptrack/web\n\nimport { init } from '@sheeptrack/web';\ninit('${publicKey}', { host: '${host}' });`,
    };
  }

  // ---- private API keys (FR-PRJ-08) ----
  @MinRole('admin')
  @Capability('manage_project')
  @Get(':projectId/api-keys')
  apiKeys(@Param('projectId') projectId: string) {
    return this.prisma.apiKey.findMany({ where: { projectId }, select: keySelect, orderBy: { createdAt: 'desc' } });
  }

  /** The secret is returned once; only its sha256 is stored. */
  @MinRole('admin')
  @Capability('manage_project')
  @Post(':projectId/api-keys')
  async createKey(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: CreateApiKeyDto) {
    const { key, secret } = await this.newKey(t, projectId, dto.name, dto.scopes);
    await this.audit.log(t.orgId!, t.principal, 'api_key.create', key.id, { scopes: dto.scopes });
    return { ...key, secret };
  }

  /** Rotation: a new secret with the same name/scopes, the old key is revoked at once. */
  @MinRole('admin')
  @Capability('manage_project')
  @Post(':projectId/api-keys/:keyId/rotate')
  async rotateKey(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('keyId', UuidParamPipe) keyId: string) {
    const old = await this.prisma.apiKey.findFirst({ where: { id: keyId, projectId, revokedAt: null } });
    if (!old) throw new NotFoundException();
    const { key, secret } = await this.newKey(t, projectId, old.name, old.scopes);
    await this.prisma.apiKey.update({ where: { id: old.id }, data: { revokedAt: new Date() } });
    await this.audit.log(t.orgId!, t.principal, 'api_key.rotate', old.id, { newKeyId: key.id });
    return { ...key, secret };
  }

  @MinRole('admin')
  @Capability('manage_project')
  @Delete(':projectId/api-keys/:keyId')
  @HttpCode(204)
  async revokeKey(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('keyId', UuidParamPipe) keyId: string) {
    const { count } = await this.prisma.apiKey.updateMany({ where: { id: keyId, projectId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new NotFoundException();
    await this.audit.log(t.orgId!, t.principal, 'api_key.revoke', keyId);
  }

  private async newKey(t: TenantStore, projectId: string, name: string, scopes: string[]) {
    const secret = `sk_${randomToken(32)}`;
    const key = await this.prisma.apiKey.create({
      data: { projectId, organizationId: t.orgId!, name, scopes, keyHash: sha256(secret), prefix: secret.slice(0, 10), createdBy: t.principal?.kind === 'user' ? t.principal.id : null },
      select: keySelect,
    });
    return { key, secret };
  }

  // ---- per-project role overrides (FR-PRJ-07) ----
  @NoCapability()
  @MinRole('admin')
  @Get(':projectId/members')
  async members(@Param('projectId') projectId: string) {
    const rows = await this.prisma.projectMember.findMany({ where: { projectId }, include: { user: { select: { email: true, name: true } } } });
    return rows.map((r) => ({ userId: r.userId, email: r.user.email, name: r.user.name, role: r.role, customRoleId: r.customRoleId }));
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Put(':projectId/members/:userId')
  async setMember(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('userId', UuidParamPipe) userId: string, @Body() dto: ProjectRoleDto) {
    const m = await this.prisma.membership.findFirst({ where: { organizationId: t.orgId, userId } });
    if (!m) throw new NotFoundException('Not a member of the organization');
    if (m.role === 'owner') throw new ForbiddenException('Owners cannot be overridden per project');
    const { row, revoked } = await this.prisma.$transaction(async (tx) => {
      const row = await tx.projectMember.upsert({
        where: { projectId_userId: { projectId, userId } },
        create: { projectId, userId, organizationId: t.orgId!, role: dto.role }, update: { role: dto.role, customRoleId: null }, // a built-in role replaces a custom one
      });
      // A lower role in this project revokes the keys and links the person made that it no longer allows (see revokeAboveRole).
      return { row, revoked: await revokeAboveRole(tx, t.orgId!, userId) };
    });
    await this.audit.log(t.orgId!, t.principal, 'project.member.role', `${projectId}:${userId}`, { role: dto.role, revoked });
    return row;
  }

  @MinRole('admin')
  @Capability('manage_members')
  @Delete(':projectId/members/:userId')
  @HttpCode(204)
  async removeMember(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('userId', UuidParamPipe) userId: string) {
    // Without the override the person falls back to their organization role, which can be lower than the override was.
    const revoked = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.projectMember.deleteMany({ where: { projectId, userId } });
      return count ? revokeAboveRole(tx, t.orgId!, userId) : null;
    });
    if (!revoked) throw new NotFoundException();
    await this.audit.log(t.orgId!, t.principal, 'project.member.remove', `${projectId}:${userId}`, { revoked });
  }
}
