import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../core/prisma.service.js';
import { isTimeZone, shiftDays, startOfDay, zoneOffset } from '../core/timezone.js';
import { TenantContext, type TenantStore } from '../core/tenant-context.js';
import { PERSONAL_DATA_DETAIL, cohortNamesPeople, personalDataHidden, personalDataRefusal } from '../auth/personal-data.js';
import { personalDataUse } from './personal-data.js';
import * as D from './dto.js';
import { EventStore } from './event-store.js';
import { QueryError, type Filters, type PropFilter, type Scope } from './sql/common.js';
import { lagSince } from './sql/funnel.js';
import type { DropErrors } from './sql/funnel-errors.js';
import type { RevenuePreview, RevenueResult, RevenueSpec, RevenueSuggestions } from './sql/revenue.js';

/** Analysis types a dashboard widget can reference, with the DTO validating their parameters. */
export const QUERY_TYPES = {
  trends: D.TrendsQueryDto, funnel: D.FunnelQueryDto, retention: D.RetentionQueryDto, paths: D.PathsQueryDto,
  lifecycle: D.LifecycleQueryDto, stickiness: D.StickinessQueryDto, correlation: D.CorrelationQueryDto,
  attribution: D.AttributionQueryDto, web: D.WebQueryDto,
} as const;
export type QueryType = keyof typeof QUERY_TYPES;

/**
 * Turns the request filters into absolute bounds. `lastDays` counts calendar days of the project's zone, the current one included: it starts
 * at midnight, so the first day of a chart is a whole one. `lastDays: 1` is the exception, the last 24 hours.
 */
export function resolveFilters(d: D.FiltersDto | undefined, tz: string, now = new Date()): Filters {
  const to = d?.dateTo ? new Date(d.dateTo) : now;
  if (Number.isNaN(to.getTime())) throw new BadRequestException('dateTo is not a date');
  const days = d?.lastDays ?? (d?.lastHours === undefined ? 30 : undefined);
  const from = d?.dateFrom ? new Date(d.dateFrom)
    : days === undefined || days === 1 ? new Date(to.getTime() - (days ? 24 : d!.lastHours!) * 3600_000)
    : shiftDays(startOfDay(new Date(to.getTime() - 1), tz), 1 - days, tz);
  if (!(from < to)) throw new BadRequestException('dateFrom must be before dateTo');
  // Measured on the clock of the project: 400 whole days last one hour more when the clocks go back in between.
  if (to.getTime() + zoneOffset(to, tz) - from.getTime() - zoneOffset(from, tz) > 400 * 86400_000) throw new BadRequestException('Period is limited to 400 days');
  return { from, to, environment: d?.environment, appVersion: d?.appVersion, properties: d?.properties as PropFilter[] | undefined, cohortIds: d?.cohortIds, excludeCohortIds: d?.excludeCohortIds };
}

/** class-validator errors of `plain` read as `cls`, one "property: reasons" line each (empty = valid). */
export async function validationErrors(cls: new () => object, plain: unknown): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, (plain ?? {}) as object), { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? { nested: 'invalid' }).join(', ')}`);
}

@Injectable()
export class AnalyticsService {
  private readonly tz = new Map<string, { tz: string; orgId: string }>();
  constructor(readonly store: EventStore, private readonly prisma: PrismaService) {}

  /** Tenant of the current request + the project timezone (cached, rarely changes). */
  async scope(projectId: string, orgId = TenantContext.orgId()): Promise<Scope> {
    let hit = this.tz.get(projectId);
    if (!hit) {
      const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { timezone: true, organizationId: true } });
      if (!p) throw new NotFoundException();
      hit = { tz: isTimeZone(p.timezone) ? p.timezone : 'UTC', orgId: p.organizationId }; // a zone stored before it was validated must not fail every analysis
      this.tz.set(projectId, hit);
      setTimeout(() => this.tz.delete(projectId), 60_000).unref();
    }
    // Checked on every call, not only on a cache miss: another organization must get a 404 for a project in the cache too.
    if (hit.orgId !== orgId) throw new NotFoundException();
    return { orgId, projectId, tz: hit.tz };
  }

  /** The project's revenue setting, read each time (one row by its key): a setting just saved counts at once. */
  async revenueSetting(projectId: string): Promise<RevenueSpec | undefined> {
    const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { revenue: true } });
    return (p?.revenue as RevenueSpec | null | undefined) ?? undefined;
  }

  /** Buyers and revenue of the period per traffic source and campaign. Filters are refused to a restricted role as `run` does. */
  async revenue(projectId: string, q: D.RevenueQueryDto): Promise<RevenueResult> {
    const tenant = TenantContext.get(), hidden = personalDataHidden(tenant);
    const use = hidden ? personalDataUse(q) : null;
    if (use) throw personalDataRefusal(use, tenant);
    const s = await this.scope(projectId);
    if (hidden) await this.refuseNamingCohorts(projectId, s.orgId, q.filters, tenant);
    const f = resolveFilters(q.filters, s.tz);
    const r = await this.revenueSetting(projectId);
    if (!r) return { configured: false, buyers: 0, purchases: 0, amounts: [], sources: [], campaigns: [] };
    return this.store.revenue(s, f, r);
  }

  /** What `r` would give over the last 30 days, before it is saved. */
  async revenuePreview(projectId: string, r: RevenueSpec): Promise<RevenuePreview> {
    const s = await this.scope(projectId);
    return this.store.revenuePreview(s, resolveFilters({ lastDays: 30 }, s.tz), r);
  }

  /** Likely purchase events of the last 30 days, and the properties of `event` that can be its amount or its currency. */
  async revenueSuggestions(projectId: string, event?: string): Promise<RevenueSuggestions> {
    const s = await this.scope(projectId);
    return this.store.revenueSuggestions(s, resolveFilters({ lastDays: 30 }, s.tz), event);
  }

  /**
   * What the people who dropped at a step met in the session where they stopped. Counts only, so open to a role without
   * view_personal_data, under the same limits as the funnel itself; that role does not get the addresses of the failed requests.
   */
  async funnelDropErrors(projectId: string, { step, ...q }: D.FunnelDropErrorsQueryDto): Promise<DropErrors> {
    const tenant = TenantContext.get(), hidden = personalDataHidden(tenant);
    const use = hidden ? personalDataUse(q) : null;
    if (use) throw personalDataRefusal(use, tenant);
    const s = await this.scope(projectId);
    if (hidden) await this.refuseNamingCohorts(projectId, s.orgId, q.filters, tenant);
    try {
      return await this.store.funnelDropErrors(s, { ...q, filters: resolveFilters(q.filters, s.tz) }, step, !hidden);
    } catch (e) {
      if (e instanceof QueryError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /**
   * Runs one analysis by type (dashboard widgets, the typed endpoints and the MCP tools share it). Under a custom role without
   * view_personal_data, a breakdown or a property filter is refused (403 capability_required) and correlation leaves out its property
   * items. `internal`: the caller added the property filter itself (MCP small-group suppression), the member chose none. `tenant`:
   * the caller's resolved tenant when it has it at hand (MCP), else the request's. `comparedTo`: this run is the previous period of one that
   * ended then, a funnel gives its users the same time to convert (`compare` does it by itself).
   * `revenue: false`: the caller has no use for the money of a funnel or an attribution (alerts, reports), do not compute it.
   */
  /** A cohort filter is personal data when the cohort singles people out (cohortNamesPeople): refused to a role without view_personal_data. */
  private async refuseNamingCohorts(projectId: string, orgId: string, filters: { cohortIds?: string[]; excludeCohortIds?: string[] } | undefined, tenant: TenantStore) {
    const ids = [...(filters?.cohortIds ?? []), ...(filters?.excludeCohortIds ?? [])];
    if (!ids.length) return;
    const cohorts = await this.prisma.withOrg(orgId, (tx) => tx.cohort.findMany({ where: { projectId, id: { in: ids } }, select: { kind: true, definition: true } }));
    if (cohorts.some((c) => cohortNamesPeople(c.kind, c.definition))) throw personalDataRefusal(PERSONAL_DATA_DETAIL.cohort, tenant);
  }

  async run(projectId: string, type: QueryType, q: any, orgId?: string, opts: { internal?: boolean; tenant?: TenantStore; comparedTo?: Date; revenue?: boolean } = {}): Promise<unknown> {
    const tenant = opts.tenant ?? TenantContext.get();
    const hidden = personalDataHidden(tenant);
    const use = hidden && !opts.internal ? personalDataUse(q) : null;
    if (use) throw personalDataRefusal(use, tenant);
    const s = await this.scope(projectId, orgId);
    if (hidden && !opts.internal) await this.refuseNamingCohorts(projectId, s.orgId, q.filters, tenant);
    const f = resolveFilters(q.filters, s.tz);
    const revenue = opts.revenue !== false && (type === 'funnel' || type === 'attribution') ? await this.revenueSetting(projectId) : undefined;
    try {
      switch (type) {
        case 'trends': return await this.store.trends(s, { ...q, filters: f });
        case 'funnel': return await this.store.funnel(s, { ...q, filters: f, revenue, ...(opts.comparedTo ? { maxLagMs: lagSince(opts.comparedTo) } : {}) });
        case 'retention': return await this.store.retention(s, { ...q, filters: f, periods: q.periods ?? 8 });
        case 'paths': return await this.store.paths(s, { ...q, filters: f });
        case 'lifecycle': return await this.store.lifecycle(s, { ...q, filters: f });
        case 'stickiness': return await this.store.stickiness(s, { ...q, filters: f });
        case 'correlation': return await this.store.correlation(s, { ...q, filters: f, eventsOnly: hidden });
        case 'attribution': return await this.store.attribution(s, { ...q, filters: f, revenue });
        case 'web': return await this.store.web(s, { ...q, filters: f });
      }
    } catch (e) {
      // Spec errors (formula, steps) are the caller's mistake, not a 500.
      if (e instanceof QueryError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Validates saved widget parameters against the DTO of their type. */
  static async validateParams(type: string, params: unknown): Promise<string[]> {
    const cls = QUERY_TYPES[type as QueryType];
    if (!cls) return [`Unknown query type "${type}"`];
    return validationErrors(cls, params);
  }
}
