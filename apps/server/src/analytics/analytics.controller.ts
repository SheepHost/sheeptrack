import { BadRequestException, Body, Controller, Get, Param, Post, Query, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MinRole, Resource, Scope, Capability, NoCapability } from '../auth/decorators.js';
import { RequestSignalInterceptor } from '../core/request-signal.js';
import { AnalyticsService, resolveFilters, validationErrors } from './analytics.service.js';
import * as D from './dto.js';
import { QueryError } from './sql/common.js';

const parseJson = <T>(s: string | undefined, what: string): T | undefined => {
  if (!s) return undefined;
  try { return JSON.parse(s) as T; } catch { throw new BadRequestException(`${what} must be valid JSON`); }
};

/** Read-only analysis endpoints. POST bodies carry the query, so they stay readable by `read` API keys and viewers. */
@ApiTags('analytics')
@MinRole('viewer')
@Scope('read')
@Resource('analytics')
@UseInterceptors(RequestSignalInterceptor)
@Controller('api/v1/projects/:projectId')
export class AnalyticsController {
  constructor(private readonly svc: AnalyticsService) {}

  // ---- events (FR-ANA-01/02) ----
  @Capability('view_personal_data') // raw events carry distinct ids and properties
  @Get('events')
  async list(@Param('projectId') pid: string, @Query() q: D.EventsListQueryDto) {
    const s = await this.svc.scope(pid);
    // The query string carries them as JSON / CSV: validate them as the body filters of the other analyses are.
    const extra = { properties: parseJson<D.PropFilterDto[]>(q.properties, 'properties'), cohortIds: q.cohortIds?.split(',').filter(Boolean), excludeCohortIds: q.excludeCohortIds?.split(',').filter(Boolean) };
    const errors = await validationErrors(D.FiltersDto, extra);
    if (errors.length) throw new BadRequestException(errors);
    const filters = resolveFilters({ dateFrom: q.dateFrom, dateTo: q.dateTo, environment: q.environment, appVersion: q.appVersion, ...extra }, s.tz);
    try {
      return await this.svc.store.list(s, { filters, name: q.name, distinctId: q.distinctId, sessionId: q.sessionId, cursor: q.cursor, limit: q.limit ?? 50 });
    } catch (e) {
      if (e instanceof QueryError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  private metaFilters(q: D.EventMetaQueryDto, tz: string) {
    return resolveFilters({ dateFrom: q.dateFrom ?? new Date(Date.now() - 7 * 86400_000).toISOString(), dateTo: q.dateTo }, tz);
  }

  @NoCapability()
  @Get('events/names')
  async names(@Param('projectId') pid: string, @Query() q: D.EventMetaQueryDto) {
    const s = await this.svc.scope(pid);
    return this.svc.store.names(s, this.metaFilters(q, s.tz), q.q, 200);
  }

  @NoCapability()
  @Get('events/properties')
  async properties(@Param('projectId') pid: string, @Query() q: D.EventMetaQueryDto) {
    const s = await this.svc.scope(pid);
    return this.svc.store.propertyKeys(s, this.metaFilters(q, s.tz), q.event);
  }

  @Capability('view_personal_data')
  @Get('events/property-values')
  async propertyValues(@Param('projectId') pid: string, @Query() q: D.EventMetaQueryDto) {
    if (!q.key) throw new BadRequestException('key is required');
    const s = await this.svc.scope(pid);
    return this.svc.store.propertyValues(s, this.metaFilters(q, s.tz), q.key, q.event);
  }

  // ---- analyses ----
  // No capability at the route: AnalyticsService.run refuses a breakdown or a property filter to a custom role without
  // view_personal_data, and correlation leaves out its property items, so the aggregates stay open to every member.
  @NoCapability()
  @Post('analytics/trends') trends(@Param('projectId') pid: string, @Body() q: D.TrendsQueryDto) { return this.svc.run(pid, 'trends', q); }
  @NoCapability()
  @Post('analytics/funnel') funnel(@Param('projectId') pid: string, @Body() q: D.FunnelQueryDto) { return this.svc.run(pid, 'funnel', q); }
  @NoCapability()
  @Post('analytics/retention') retention(@Param('projectId') pid: string, @Body() q: D.RetentionQueryDto) { return this.svc.run(pid, 'retention', q); }
  @NoCapability()
  @Post('analytics/paths') paths(@Param('projectId') pid: string, @Body() q: D.PathsQueryDto) { return this.svc.run(pid, 'paths', q); }
  @NoCapability()
  @Post('analytics/lifecycle') lifecycle(@Param('projectId') pid: string, @Body() q: D.LifecycleQueryDto) { return this.svc.run(pid, 'lifecycle', q); }
  @NoCapability()
  @Post('analytics/stickiness') stickiness(@Param('projectId') pid: string, @Body() q: D.StickinessQueryDto) { return this.svc.run(pid, 'stickiness', q); }
  @NoCapability()
  @Post('analytics/correlation') correlation(@Param('projectId') pid: string, @Body() q: D.CorrelationQueryDto) { return this.svc.run(pid, 'correlation', q); }
  @NoCapability()
  @Post('analytics/attribution') attribution(@Param('projectId') pid: string, @Body() q: D.AttributionQueryDto) { return this.svc.run(pid, 'attribution', q); }
  @NoCapability()
  @Post('analytics/web') web(@Param('projectId') pid: string, @Body() q: D.WebQueryDto) { return this.svc.run(pid, 'web', q); }

  // ---- revenue ----
  @NoCapability()
  @Post('analytics/revenue') revenue(@Param('projectId') pid: string, @Body() q: D.RevenueQueryDto) { return this.svc.revenue(pid, q); }

  /** For the person who fills in the setting: likely purchase events, and the properties that can be the amount or the currency. */
  @MinRole('admin')
  @Capability('manage_project')
  @Get('analytics/revenue/suggestions') revenueSuggestions(@Param('projectId') pid: string, @Query() q: D.RevenueSuggestionsQueryDto) { return this.svc.revenueSuggestions(pid, q.event); }

  /** Total of the last 30 days with a setting that is not saved yet. */
  @MinRole('admin')
  @Capability('manage_project')
  @Post('analytics/revenue/preview') revenuePreview(@Param('projectId') pid: string, @Body() r: D.RevenueSettingDto) { return this.svc.revenuePreview(pid, r); }

  /** Users who dropped at a funnel step, with their last session (link to the replay, FR-ANA-04 / RPW-08). */
  @Capability('view_personal_data') // lists the persons who dropped
  @Post('analytics/funnel/dropped')
  async dropped(@Param('projectId') pid: string, @Body() { step, limit, offset, ...q }: D.FunnelDroppedQueryDto) {
    const s = await this.svc.scope(pid);
    try {
      return await this.svc.store.funnelDropped(s, { ...q, filters: resolveFilters(q.filters, s.tz) }, step, limit ?? 100, offset ?? 0);
    } catch (e) {
      if (e instanceof QueryError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Errors, failed requests and rage clicks met by the people who dropped at a step. Counts only: names are in funnel/dropped. */
  @NoCapability()
  @Post('analytics/funnel/dropped/errors')
  dropErrors(@Param('projectId') pid: string, @Body() q: D.FunnelDropErrorsQueryDto) { return this.svc.funnelDropErrors(pid, q); }
}
