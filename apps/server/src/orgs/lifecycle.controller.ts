import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { MinRole, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { config } from '../config.js';
import { withAdvisoryLock } from '../core/lock.js';
import { renewing } from '../billing/billing.service.js';
import { AuditService } from '../core/audit.service.js';
import { randomToken } from '../core/crypto.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service, exportKey, orgPrefix } from '../core/s3.service.js';
import { archiveChunks, dbExportSource, exportCutoffs, type ExportStats } from '../gdpr/org-export.js';
import type { TenantStore } from '../core/tenant-context.js';
import { ExportGate } from './export-gate.js';
import { GrantSupportDto, RequestDeletionDto } from './lifecycle.dto.js';

type ExportResult = { id: string; bytes: number; blobs: number; eventsTruncated: boolean; tables: ExportStats['tables'] };
const EXPORT_ID_RE = /^[A-Za-z0-9_-]{8,60}$/;
const EXPORT_LIST_MAX = 50;

/** FR-ORG-12 (export, deletion with grace period) and FR-ORG-13 (support access grants). Owner only; refused in a support session. */
@ApiTags('organizations')
@Controller('api/v1/organizations/:orgId')
export class OrgLifecycleController {
  /** Exports run for minutes and read the database continuously: capped per instance (config.exportConcurrency) and one per organization. */
  private readonly exports = new ExportGate(config.exportConcurrency);

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly s3: S3Service) {}

  private owner(t: TenantStore) {
    if (t.principal?.support) throw new ForbiddenException('Not available during a support session');
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Sessions only');
  }

  // ---- export ----
  /**
   * Full export: one gzipped JSON archive in S3 (all tenant tables, members, projects, key metadata, events) plus the
   * list of every blob the organization owns in the bucket. Streamed end to end (paged reads -> gzip -> multipart upload):
   * memory is one batch plus one upload part whatever the volume, and no database transaction stays open during the upload. Rows past their
   * project's retention are left out. Events are capped at 1M rows (flagged in the archive).
   * 409 while another export of the organization runs (on any replica), 429 + Retry-After when this instance is at its limit.
   */
  @MinRole('owner')
  @Capability('export_data')
  @Post('export')
  async createExport(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    this.owner(t);
    const release = this.exports.acquire(orgId);
    try {
      let result: ExportResult | undefined;
      // Cross-replica guard (the gate only knows this process): a second export of the same organization elsewhere is refused.
      const ran = await withAdvisoryLock(`org-export.${orgId}`, async () => { result = await this.runExport(t, orgId); });
      if (!ran || !result) throw new ConflictException('An export is already running for this organization: wait for it to finish');
      return result;
    } finally {
      release();
    }
  }

  private async runExport(t: TenantStore, orgId: string): Promise<ExportResult> {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, include: { plan: true } });
    const [members, projects, apiKeys] = await Promise.all([
      this.prisma.membership.findMany({ where: { organizationId: orgId }, include: { user: { select: { email: true, name: true } } } }),
      this.prisma.project.findMany({ where: { organizationId: orgId } }),
      this.prisma.apiKey.findMany({ where: { organizationId: orgId }, select: { id: true, projectId: true, name: true, prefix: true, scopes: true, createdAt: true, revokedAt: true } }),
    ]);
    const head = {
      exportedAt: new Date().toISOString(), format: 'sheeptrack-org-export/1',
      organization: { id: org.id, name: org.name, plan: org.plan?.name ?? null, settings: org.settings, createdAt: org.createdAt },
      members: members.map((m) => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role })),
      projects, apiKeys,
    };
    const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomToken(6)}`;
    const stats: ExportStats = { tables: {}, blobs: 0, eventsTruncated: false };
    // No transaction spans the upload: every page of rows is read in its own short one, so the export may last as long as the volume needs.
    const cutoffs = await this.prisma.withOrg(orgId, (tx) => exportCutoffs(tx, projects, new Date()));
    const source = dbExportSource(this.prisma, orgId, cutoffs, () => this.s3.list(orgPrefix(orgId)));
    const bytes = await pipeline(Readable.from(archiveChunks(head, source, stats)), createGzip(), (gz) => this.s3.putStream(exportKey(orgId, `${id}.json.gz`), gz, 'application/gzip'));
    await this.audit.log(orgId, t.principal, 'organization.export', id, { bytes, blobs: stats.blobs });
    return { id, bytes, blobs: stats.blobs, eventsTruncated: stats.eventsTruncated, tables: stats.tables };
  }

  /** Archives already made, newest first (an export that is still being written is not there yet). */
  @MinRole('owner')
  @Capability('export_data')
  @Get('exports')
  async listExports(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    this.owner(t);
    const prefix = exportKey(orgId), out: Array<{ id: string; bytes: number; createdAt: Date }> = [];
    for await (const o of this.s3.list(prefix)) {
      const id = o.key.slice(prefix.length).replace(/\.json\.gz$/, '');
      if (EXPORT_ID_RE.test(id)) out.push({ id, bytes: o.size, createdAt: o.lastModified });
    }
    return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, EXPORT_LIST_MAX);
  }

  @MinRole('owner')
  @Capability('export_data')
  @Get('exports/:exportId')
  async download(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('exportId') id: string, @Res() res: Response) {
    this.owner(t);
    if (!EXPORT_ID_RE.test(id)) throw new NotFoundException();
    const obj = await this.s3.getStream(exportKey(orgId, `${id}.json.gz`)).catch(() => null);
    if (!obj) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'organization.export.download', id);
    res.setHeader('Content-Type', 'application/gzip').setHeader('Content-Disposition', `attachment; filename="sheeptrack-${id}.json.gz"`);
    if (obj.size !== undefined) res.setHeader('Content-Length', obj.size);
    await pipeline(obj.body, res).catch(() => undefined); // headers are out: a failure can only cut the connection (pipeline destroys both ends)
  }

  // ---- deletion with grace period ----
  @NoCapability()
  @MinRole('owner')
  @Get('deletion')
  async deletionStatus(@Param('orgId') orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { deletionRequestedAt: true, deletionScheduledAt: true } });
    return { pending: !!o.deletionScheduledAt, requestedAt: o.deletionRequestedAt, scheduledAt: o.deletionScheduledAt, graceDays: config.orgDeletionGraceDays };
  }

  /** Data, blobs and keys are removed by the daily retention task once the grace period is over; until then it can be cancelled. */
  @NoCapability()
  @MinRole('owner')
  @Post('deletion')
  @HttpCode(200)
  async requestDeletion(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: RequestDeletionDto) {
    this.owner(t);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { stripeSubscriptionId: true, billingStatus: true, cancelAtPeriodEnd: true } });
    if (renewing(org)) {
      throw new ConflictException({ statusCode: 409, message: 'Cancel the subscription from the billing portal first, then request the deletion', subscriptionActive: true });
    }
    const now = new Date();
    const scheduled = new Date(now.getTime() + (dto.graceDays ?? config.orgDeletionGraceDays) * 86_400_000);
    await this.prisma.organization.update({ where: { id: orgId }, data: { deletionRequestedAt: now, deletionScheduledAt: scheduled } });
    await this.audit.log(orgId, t.principal, 'organization.deletion.request', orgId, { scheduledAt: scheduled.toISOString() });
    return { pending: true, requestedAt: now, scheduledAt: scheduled };
  }

  @NoCapability()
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
  @Capability('manage_organization')
  @Get('support-access')
  grants(@Param('orgId') orgId: string) {
    return this.prisma.supportAccessGrant.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 50 });
  }

  @NoCapability()
  @MinRole('owner')
  @Post('support-access')
  async grant(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: GrantSupportDto) {
    this.owner(t);
    const g = await this.prisma.supportAccessGrant.create({ data: { organizationId: orgId, grantedBy: t.principal!.id, expiresAt: new Date(Date.now() + (dto.hours ?? 24) * 3_600_000) } });
    await this.audit.log(orgId, t.principal, 'support.grant', g.id, { expiresAt: g.expiresAt.toISOString() });
    return g;
  }

  @NoCapability()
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
