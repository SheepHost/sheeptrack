import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AnalyticsService, type QueryType } from '../analytics/analytics.service.js';
import { AuditService } from '../core/audit.service.js';
import { decodeKeyset, encodeKeyset, keysetOf } from '../core/keyset.js';
import { limiter } from '../core/limit.js';
import { PrismaService } from '../core/prisma.service.js';
import type { Principal, TenantStore } from '../core/tenant-context.js';
import { CapabilityRequiredException } from '../auth/capabilities.js';
import type { WidgetDto } from './dto.js';

/** Notes `annotations()` returns at most: a full answer may be cut. */
export const ANNOTATIONS_LIMIT = 1000;
/** Same cap as the API's dashboard DTOs (ArrayMaxSize). */
export const DASHBOARD_WIDGETS_MAX = 50;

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

  /** Dashboard and its audit record commit together (used by the MCP tools, where the caller is a key). */
  async createAudited(orgId: string, projectId: string, actor: Principal | undefined, d: { name: string; widgets?: WidgetDto[] }, via: string) {
    const widgets = await this.widgets(d.widgets);
    return this.prisma.withOrg(orgId, async (tx) => {
      const row = await tx.dashboard.create({ data: { projectId, organizationId: orgId, name: d.name, widgets, createdBy: actor?.kind === 'user' ? actor.id : undefined } });
      await this.audit.log(orgId, actor, 'dashboard.create', row.id, { via, widgets: widgets.length }, tx);
      return row;
    });
  }

  /**
   * Appends one widget to a dashboard, audited. The row is locked while it is read and written back, so two calls at once both land
   * (a plain read then update would let the second overwrite the first).
   */
  async addWidgetAudited(orgId: string, projectId: string, id: string, actor: Principal | undefined, w: WidgetDto, via: string) {
    const [widget] = await this.widgets([w]);
    return this.prisma.withOrg(orgId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM dashboards WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid FOR UPDATE`;
      if (!locked.length) throw new NotFoundException();
      const cur = await tx.dashboard.findUniqueOrThrow({ where: { id } });
      const list = Array.isArray(cur.widgets) ? cur.widgets : [];
      if (list.length >= DASHBOARD_WIDGETS_MAX) throw new BadRequestException(`A dashboard holds at most ${DASHBOARD_WIDGETS_MAX} widgets`);
      const row = await tx.dashboard.update({ where: { id }, data: { widgets: [...list, widget] as object[] } });
      await this.audit.log(orgId, actor, 'dashboard.widget.add', id, { via, type: w.type }, tx);
      return row;
    });
  }

  /** `updatedAt`: the version the caller edited. A list of widgets replaces the whole list, so one made from an older version would drop what was added since. */
  async update(orgId: string, projectId: string, id: string, d: { name?: string; widgets?: WidgetDto[]; updatedAt?: string }) {
    await this.get(orgId, projectId, id);
    const widgets = d.widgets ? await this.widgets(d.widgets) : undefined;
    return this.prisma.withOrg(orgId, async (tx) => {
      if (d.updatedAt !== undefined) {
        await tx.$queryRaw`SELECT id FROM dashboards WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid FOR UPDATE`; // held until the update: two saves at once cannot both pass
        const cur = await tx.dashboard.findUnique({ where: { id } });
        if (!cur) throw new NotFoundException();
        if (cur.updatedAt.getTime() !== Date.parse(d.updatedAt)) {
          throw new ConflictException({ statusCode: 409, error: 'dashboard_changed', message: 'This dashboard was changed since you read it. Read it again, then repeat your change.', updatedAt: cur.updatedAt });
        }
      }
      return tx.dashboard.update({ where: { id }, data: { name: d.name, widgets } });
    });
  }

  async remove(orgId: string, projectId: string, id: string) {
    await this.get(orgId, projectId, id);
    await this.prisma.withOrg(orgId, (tx) => tx.dashboard.delete({ where: { id } }));
  }

  /**
   * Runs every widget, two at a time (each may fork); a failing widget reports its error without breaking the others. A widget the
   * caller's custom role refuses (a breakdown without view_personal_data) also carries `code`, `capability` and `reason`, so the
   * dashboard can say why instead of showing a failure. `tenant`: the caller's when it has it at hand (MCP), else the request's.
   */
  async results(orgId: string, projectId: string, id: string, tenant?: TenantStore) {
    const d = await this.get(orgId, projectId, id);
    const widgets = d.widgets as unknown as (WidgetDto & { id: string })[];
    const slot = limiter(2);
    return Promise.all(widgets.map((w) => slot(async () => {
      // No money: the widgets do not show it, and a dashboard may be shared publicly by someone who never meant to publish their sales.
      try { return { id: w.id, type: w.type, result: await this.analytics.run(projectId, w.type as QueryType, w.params, orgId, { tenant, revenue: false }) }; }
      catch (e) {
        if (e instanceof CapabilityRequiredException) return { id: w.id, type: w.type, error: e.message, code: 'capability_required', capability: e.capability, reason: e.detail?.reason };
        return { id: w.id, type: w.type, error: (e as Error).message };
      }
    })));
  }

  // ---- annotations (FR-ADV-10) ----
  /** At most ANNOTATIONS_LIMIT notes, oldest first, from `from` INCLUDED (gte) to `to` excluded. */
  annotations(orgId: string, projectId: string, from?: string, to?: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.annotation.findMany({
      where: { projectId, ts: { gte: from ? new Date(from) : undefined, lt: to ? new Date(to) : undefined } }, orderBy: { ts: 'asc' }, take: ANNOTATIONS_LIMIT,
    }));
  }

  /**
   * One page of ANNOTATIONS_LIMIT notes at most, oldest first (ts, id), from `from` included to `to` excluded. `nextCursor` is set when more
   * follow: unlike `from`, it moves past notes that share one ts.
   */
  async annotationsPage(orgId: string, projectId: string, from?: string, to?: string, cursor?: string) {
    const at = cursor ? decodeKeyset(cursor) : undefined;
    const atDate = at && new Date(at.ts.slice(0, 23) + 'Z');
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.annotation.findMany({
      where: {
        projectId, ts: { gte: from ? new Date(from) : undefined, lt: to ? new Date(to) : undefined },
        ...(at && atDate ? { OR: [{ ts: { gt: atDate } }, { ts: atDate, id: { gt: at.id } }] } : {}),
      },
      orderBy: [{ ts: 'asc' }, { id: 'asc' }], take: ANNOTATIONS_LIMIT + 1,
    }));
    const items = rows.slice(0, ANNOTATIONS_LIMIT);
    const last = rows.length > ANNOTATIONS_LIMIT ? items[items.length - 1] : undefined;
    return { items, nextCursor: last ? encodeKeyset(keysetOf(last.ts, last.id)) : null };
  }

  /** Annotation and its audit record commit together: a failing audit write leaves no annotation to duplicate on retry. */
  addAnnotationAudited(orgId: string, projectId: string, actor: Principal | undefined, d: { ts: string; text: string }, via: string) {
    const createdBy = actor?.kind === 'user' ? actor.id : undefined;
    return this.prisma.withOrg(orgId, async (tx) => {
      const row = await tx.annotation.create({ data: { projectId, organizationId: orgId, ts: new Date(d.ts), text: d.text, createdBy } });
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
