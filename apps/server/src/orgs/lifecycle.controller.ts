import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { gzipSync } from 'node:zlib';
import { MinRole, Tenant } from '../auth/decorators.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken } from '../core/crypto.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { GrantSupportDto, RequestDeletionDto } from './lifecycle.dto.js';

/** Tenant tables exported as raw rows (names are constants, never user input). */
const TABLES = [
  'persons', 'sessions', 'replay_chunks', 'issues', 'sourcemaps', 'dashboards', 'feature_flags', 'feature_flag_history', 'experiments',
  'cohorts', 'cohort_members', 'identity_links', 'heatmap_aggregates', 'annotations', 'consent_configs', 'consent_logs', 'org_usage', 'audit_log',
] as const;
const MAX_EXPORT_EVENTS = 1_000_000;
const EXPORT_ID_RE = /^[A-Za-z0-9_-]{8,60}$/;
const exportKey = (orgId: string, id: string) => `exports/${orgId}/${id}.json.gz`;

/** FR-ORG-12 (export, deletion with grace period) and FR-ORG-13 (support access grants). Owner only; refused in a support session. */
@ApiTags('organizations')
@Controller('api/v1/organizations/:orgId')
export class OrgLifecycleController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly s3: S3Service) {}

  private owner(t: TenantStore) {
    if (t.principal?.support) throw new ForbiddenException('Not available during a support session');
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Sessions only');
  }

  // ---- export ----
  /**
   * Full export: one gzipped JSON archive in S3 (all tenant tables, members, projects, key metadata, events) plus the
   * list of every blob the organization owns in the bucket. shortcut: built in memory, events capped at 1M rows (flagged in the archive).
   */
  @MinRole('owner')
  @Post('export')
  async createExport(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    this.owner(t);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const [members, projects, apiKeys] = await Promise.all([
      this.prisma.membership.findMany({ where: { organizationId: orgId }, include: { user: { select: { email: true, name: true } } } }),
      this.prisma.project.findMany({ where: { organizationId: orgId } }),
      this.prisma.apiKey.findMany({ where: { organizationId: orgId }, select: { id: true, projectId: true, name: true, prefix: true, scopes: true, createdAt: true, revokedAt: true } }),
    ]);
    const tables: Record<string, unknown[]> = {};
    await this.prisma.withOrg(orgId, async (tx) => {
      for (const name of TABLES) tables[name] = (await tx.$queryRawUnsafe<{ r: unknown }[]>(`SELECT row_to_json(_r) AS r FROM ${name} _r WHERE organization_id = $1::uuid`, orgId)).map((r) => r.r);
      tables.events = (await tx.$queryRawUnsafe<{ r: unknown }[]>(`SELECT row_to_json(_r) AS r FROM events _r WHERE organization_id = $1::uuid ORDER BY ts LIMIT ${MAX_EXPORT_EVENTS + 1}`, orgId)).map((r) => r.r);
    }, { timeout: 600_000 });
    const eventsTruncated = tables.events.length > MAX_EXPORT_EVENTS;
    if (eventsTruncated) tables.events.length = MAX_EXPORT_EVENTS;
    const blobs: { key: string; size: number }[] = [];
    for await (const o of this.s3.list(`o/${orgId}/`)) blobs.push({ key: o.key, size: o.size });

    const archive = {
      exportedAt: new Date().toISOString(), format: 'sheeptrack-org-export/1',
      organization: { id: org.id, name: org.name, plan: org.plan?.name ?? null, settings: org.settings, createdAt: org.createdAt },
      members: members.map((m) => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role })),
      projects, apiKeys, tables, eventsTruncated, blobs,
    };
    const body = gzipSync(JSON.stringify(archive, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
    const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomToken(6)}`;
    await this.s3.put(exportKey(orgId, id), body, 'application/gzip');
    await this.audit.log(orgId, t.principal, 'organization.export', id, { bytes: body.length, blobs: blobs.length });
    return { id, bytes: body.length, blobs: blobs.length, eventsTruncated, tables: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])) };
  }

  @MinRole('owner')
  @Get('exports/:exportId')
  async download(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('exportId') id: string, @Res() res: Response) {
    this.owner(t);
    if (!EXPORT_ID_RE.test(id)) throw new NotFoundException();
    const body = await this.s3.get(exportKey(orgId, id)).catch(() => null);
    if (!body) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'organization.export.download', id);
    res.setHeader('Content-Type', 'application/gzip').setHeader('Content-Disposition', `attachment; filename="sheeptrack-${id}.json.gz"`).send(body);
  }

  // ---- deletion with grace period ----
  @MinRole('owner')
  @Get('deletion')
  async deletionStatus(@Param('orgId') orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { deletionRequestedAt: true, deletionScheduledAt: true } });
    return { pending: !!o.deletionScheduledAt, requestedAt: o.deletionRequestedAt, scheduledAt: o.deletionScheduledAt };
  }

  /** Data, blobs and keys are removed by the daily retention task once the grace period is over; until then it can be cancelled. */
  @MinRole('owner')
  @Post('deletion')
  @HttpCode(200)
  async requestDeletion(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: RequestDeletionDto) {
    this.owner(t);
    const now = new Date();
    const scheduled = new Date(now.getTime() + (dto.graceDays ?? config.orgDeletionGraceDays) * 86_400_000);
    await this.prisma.organization.update({ where: { id: orgId }, data: { deletionRequestedAt: now, deletionScheduledAt: scheduled } });
    await this.audit.log(orgId, t.principal, 'organization.deletion.request', orgId, { scheduledAt: scheduled.toISOString() });
    return { pending: true, requestedAt: now, scheduledAt: scheduled };
  }

  @MinRole('owner')
  @Delete('deletion')
  @HttpCode(204)
  async cancelDeletion(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    this.owner(t);
    await this.prisma.organization.update({ where: { id: orgId }, data: { deletionRequestedAt: null, deletionScheduledAt: null } });
    await this.audit.log(orgId, t.principal, 'organization.deletion.cancel', orgId);
  }

  // ---- support access (FR-ORG-13) ----
  @MinRole('admin')
  @Get('support-access')
  grants(@Param('orgId') orgId: string) {
    return this.prisma.supportAccessGrant.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  @MinRole('owner')
  @Post('support-access')
  async grant(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: GrantSupportDto) {
    this.owner(t);
    const g = await this.prisma.supportAccessGrant.create({ data: { organizationId: orgId, grantedBy: t.principal!.id, expiresAt: new Date(Date.now() + (dto.hours ?? 24) * 3_600_000) } });
    await this.audit.log(orgId, t.principal, 'support.grant', g.id, { expiresAt: g.expiresAt.toISOString() });
    return g;
  }

  @MinRole('owner')
  @Delete('support-access/:grantId')
  @HttpCode(204)
  async revoke(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('grantId', ParseUUIDPipe) grantId: string) {
    this.owner(t);
    const { count } = await this.prisma.supportAccessGrant.updateMany({ where: { id: grantId, organizationId: orgId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!count) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'support.revoke', grantId);
  }
}
