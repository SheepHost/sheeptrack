import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AnalyticsService, type QueryType } from '../analytics/analytics.service.js';
import { AuditService } from '../core/audit.service.js';
import { limiter } from '../core/limit.js';
import { PrismaService } from '../core/prisma.service.js';
import type { Principal } from '../core/tenant-context.js';
import type { WidgetDto } from './dto.js';

/** Notes `annotations()` returns at most: a full answer may be cut. */
export const ANNOTATIONS_LIMIT = 1000;

@Injectable()
export class DashboardsService {
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly audit: AuditService) {}

  /** Widgets are saved queries: reject parameters their analysis would refuse, and give each an id. */
  private async widgets(ws: WidgetDto[] = []): Promise<object[]> {
    const out: object[] = [];
    for (const w of ws) {
      const errs = await AnalyticsService.validateParams(w.type, w.params);
      if (errs.length) throw new BadRequestException(`Widget "${w.title}": ${errs.join('; ')}`);
      out.push({ ...w, id: w.id ?? randomUUID() });
    }
    return out;
  }

  list(orgId: string, projectId: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.dashboard.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } }));
  }

  async get(orgId: string, projectId: string, id: string) {
    const d = await this.prisma.withOrg(orgId, (tx) => tx.dashboard.findFirst({ where: { id, projectId } }));
    if (!d) throw new NotFoundException();
    return d;
  }

  async create(orgId: string, projectId: string, createdBy: string | undefined, d: { name: string; widgets?: WidgetDto[] }) {
    const widgets = await this.widgets(d.widgets);
    return this.prisma.withOrg(orgId, (tx) => tx.dashboard.create({ data: { projectId, organizationId: orgId, name: d.name, widgets, createdBy } }));
  }

  async update(orgId: string, projectId: string, id: string, d: { name?: string; widgets?: WidgetDto[] }) {
    await this.get(orgId, projectId, id);
    const widgets = d.widgets ? await this.widgets(d.widgets) : undefined;
    return this.prisma.withOrg(orgId, (tx) => tx.dashboard.update({ where: { id }, data: { name: d.name, widgets } }));
  }

  async remove(orgId: string, projectId: string, id: string) {
    await this.get(orgId, projectId, id);
    await this.prisma.withOrg(orgId, (tx) => tx.dashboard.delete({ where: { id } }));
  }

  /** Runs every widget, two at a time (each may fork); a failing widget reports its error without breaking the others. */
  async results(orgId: string, projectId: string, id: string) {
    const d = await this.get(orgId, projectId, id);
    const widgets = d.widgets as unknown as (WidgetDto & { id: string })[];
    const slot = limiter(2);
    return Promise.all(widgets.map((w) => slot(async () => {
      try { return { id: w.id, type: w.type, result: await this.analytics.run(projectId, w.type as QueryType, w.params, orgId) }; }
      catch (e) { return { id: w.id, type: w.type, error: (e as Error).message }; }
    })));
  }

  // ---- annotations (FR-ADV-10) ----
  /** At most ANNOTATIONS_LIMIT notes, oldest first, from `from` INCLUDED (gte) to `to` excluded. */
  annotations(orgId: string, projectId: string, from?: string, to?: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.annotation.findMany({
      where: { projectId, ts: { gte: from ? new Date(from) : undefined, lt: to ? new Date(to) : undefined } }, orderBy: { ts: 'asc' }, take: ANNOTATIONS_LIMIT,
    }));
  }

  addAnnotation(orgId: string, projectId: string, createdBy: string | undefined, d: { ts: string; text: string }) {
    return this.prisma.withOrg(orgId, (tx) => tx.annotation.create({ data: { projectId, organizationId: orgId, ts: new Date(d.ts), text: d.text, createdBy } }));
  }

  /** Annotation and its audit record commit together: a failing audit write leaves no annotation to duplicate on retry. */
  addAnnotationAudited(orgId: string, projectId: string, actor: Principal | undefined, d: { ts: string; text: string }, via: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const row = await tx.annotation.create({ data: { projectId, organizationId: orgId, ts: new Date(d.ts), text: d.text } });
      await this.audit.log(orgId, actor, 'annotation.create', row.id, { via }, tx);
      return row;
    });
  }

  async updateAnnotation(orgId: string, projectId: string, id: string, d: { ts?: string; text?: string }) {
    const n = await this.prisma.withOrg(orgId, (tx) => tx.annotation.updateMany({ where: { id, projectId }, data: { ts: d.ts ? new Date(d.ts) : undefined, text: d.text } }));
    if (!n.count) throw new NotFoundException();
    return this.prisma.withOrg(orgId, (tx) => tx.annotation.findUniqueOrThrow({ where: { id } }));
  }

  async removeAnnotation(orgId: string, projectId: string, id: string) {
    const n = await this.prisma.withOrg(orgId, (tx) => tx.annotation.deleteMany({ where: { id, projectId } }));
    if (!n.count) throw new NotFoundException();
  }
}
