import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import * as z from 'zod/v4';
import type { Capability, Restriction } from '../auth/capabilities.js';
import { ROLE_RANK } from '../auth/decorators.js';
import { hasScope, type Resource } from '../auth/scopes.js';
import type { Role } from '../generated/prisma/enums.js';
import { AnalyticsService, resolveFilters, validationErrors, type QueryType } from '../analytics/analytics.service.js';
import type { CohortsService } from '../cohorts/cohorts.service.js';
import { CreateCohortDto } from '../cohorts/dto.js';
import type { TenantStore } from '../core/tenant-context.js';
import { ANNOTATIONS_LIMIT, DASHBOARD_WIDGETS_MAX, type DashboardsService } from '../dashboards/dashboards.service.js';
import type { WidgetDto } from '../dashboards/dto.js';
import type { ExperimentsService } from '../experiments/experiments.service.js';
import { CreateFlagDto } from '../flags/dto.js';
import type { FlagsService } from '../flags/flags.service.js';
import type { HeatmapsService } from '../heatmaps/heatmaps.service.js';
import type { IngestService } from '../ingest/ingest.service.js';
import type { IssuesService } from '../issues/issues.service.js';
import type { ModuleGate } from '../modules/gate.js';
import type { SessionSummarizer } from '../modules/session-summarizer.js';
import { redact, redactName } from '../core/timeline.js';
import { PATHS_DEFAULT_LIMIT, PATHS_MAX_LIMIT } from '../analytics/sql/paths.js';
import { checkValueProperty, maskPathsResult, maskWebResult, pathPattern, scrubFields, suppressFewBuyers, suppressSmallGroups } from './mask.js';
import { RESULT_TOOLS } from './results.js';

/** What a tool may touch: the existing services, scoped to the key's tenant. */
export interface ToolCtx {
  t: TenantStore & { orgId: string; projectId: string };
  publicKey: string;
  req: Request;
  analytics: AnalyticsService;
  flags: FlagsService;
  experiments: ExperimentsService;
  issues: IssuesService;
  ingest: IngestService;
  cohorts: CohortsService;
  dashboards: DashboardsService;
  heatmaps: HeatmapsService;
  /** Provided by the commercial edition (ai_replay); undefined in the community edition. */
  summarizer?: SessionSummarizer;
  gate: ModuleGate;
}

export interface Tool {
  name: string;
  write: boolean;
  /** Area of the API the tool belongs to: a key needs `<resource>:read|write` or the `read`/`write` wildcard. */
  resource: Resource;
  /** Off in the default allow-list (cost, or data closer to a person): an admin ticks it in Settings > AI agents. */
  optIn?: boolean;
  /** Not a write (no write scope needed, gated by optIn) but not read-only either: it can store data or spend budget.
   *  Advertised to clients with readOnlyHint false. */
  sideEffects?: boolean;
  /** Capabilities the tool needs besides the one its write scope implies (a read tool built from replay events needs view_replays). */
  needs?: Capability[];
  description: string;
  input: z.ZodRawShape;
  run(ctx: ToolCtx, args: any): Promise<unknown>;
}

// ---- output shaping: aggregates and configuration only, never person-level data ----

/** Flag rules (filters) and payloads can hold e-mails or id lists: only the switch, rollout and variant weights leave. */
export const flagView = (f: { id: string; key: string; name: string; environment: string; active: boolean; effectiveActive?: boolean; rolloutPercent: number; variants: unknown; updatedAt: Date }) => ({
  id: f.id, key: code(f.key), name: text(f.name), environment: f.environment, active: f.active, effectiveActive: f.effectiveActive ?? f.active,
  rolloutPercent: f.rolloutPercent,
  variants: Array.isArray(f.variants) ? f.variants.map((v: { key?: unknown; weight?: unknown }) => ({ key: code(v.key), weight: v.weight })) : null,
  updatedAt: f.updatedAt,
});

/** Issue groups carry counts and versions; occurrences (distinct ids, sessions, stacks) are left out. */
export const issueView = (i: { id: string; title: string; status: string; count: bigint | number; firstSeen: Date; lastSeen: Date; lastVersion: string | null; people?: number }) => ({
  // The title is built from the client's error message ('Invalid token for jane@example.com'): redacted like every other free text.
  id: i.id, title: text(i.title), status: i.status, count: Number(i.count), firstSeen: i.firstSeen, lastSeen: i.lastSeen, lastVersion: i.lastVersion === null ? null : code(i.lastVersion),
  ...(i.people === undefined ? {} : { peopleAffected: i.people }),
});

/** Cohort rules hold person-property values (an e-mail, an id list) and members are people: name, kind and size only. */
export const cohortView = (c: { id: string; name: string; kind: string; memberCount: number; lastComputedAt: Date | null; createdAt: Date }) => ({
  id: c.id, name: text(c.name), kind: c.kind, memberCount: c.memberCount, lastComputedAt: c.lastComputedAt, createdAt: c.createdAt,
});

/** Widget queries can filter on property values (an e-mail, an id): title and analysis type only, never the parameters. */
export const dashboardView = (d: { id: string; name: string; widgets: unknown; createdAt: Date; updatedAt?: Date }) => ({
  id: d.id, name: text(d.name),
  widgets: list(d.widgets).map((w) => { const x = w as Record<string, unknown>; return { id: x.id, title: text(x.title), type: x.type }; }),
  createdAt: d.createdAt,
});

export const annotationView = (a: { id: string; ts: Date; text: string }) => ({ id: a.id, ts: a.ts, text: text(a.text) });

/** A list that may not be complete: the agent is told, and given the cursor of the next page when there is one. */
const paged = <T>(items: T[], nextCursor: string | null) => ({ items, truncated: nextCursor !== null, nextCursor });

export { ANNOTATIONS_LIMIT };

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? redact(v) : '');
/** Code names (event names, flag and variant keys, versions): see redactName. */
const code = (v: unknown) => (typeof v === 'string' ? redactName(v) : '');
/** Session summary for agents: texts, outcome and segments only (no distinct id, no URL with parameters: the summary is
 *  built from anonymized events). Model text is redacted again on the way out. */
export const summaryView = (s: { summary: string; intent: string; outcome: string; frictions: unknown; reproSteps: unknown; segments: unknown; lang: string | null; createdAt: Date }) => ({
  summary: text(s.summary), intent: text(s.intent), outcome: s.outcome,
  frictions: list(s.frictions).map((f) => ({ t: (f as { t?: unknown }).t, text: text((f as { text?: unknown }).text) })),
  reproSteps: list(s.reproSteps).map(text),
  segments: list(s.segments).map((g) => { const x = g as Record<string, unknown>; return { startMs: x.startMs, endMs: x.endMs, tone: x.tone, label: text(x.label) }; }),
  lang: s.lang, generatedAt: s.createdAt,
});

const CODE_FIELDS: ReadonlySet<string> = new Set(['event', 'name', 'key', 'flagKey', 'variant', 'control', 'breakdown', 'label', 'goalEvent']);
const codeFields = <T>(v: T): T => scrubFields(v, CODE_FIELDS, redactName);

// ---- input schemas (the DTOs stay authoritative: validateParams runs on every analysis) ----

const filters = z.object({
  lastDays: z.number().int().min(1).max(400).optional().describe('Period ending now: calendar days of the project time zone, today included (default 30; 1 = the last 24 hours)'),
  dateFrom: z.iso.datetime().optional(),
  dateTo: z.iso.datetime().optional().describe('Exclusive upper bound (default now)'),
  environment: z.enum(['prod', 'dev']).optional(),
}).optional();
const event = z.string().min(1).max(200);

/**
 * A widget an agent may save: the analyses of query_trends (counts and unique users only), query_funnel and query_retention, with no
 * property filter or breakdown. get_dashboard_results runs saved widgets without the masking of the query tools, so a widget written
 * here must not be able to count what those tools refuse (events of one e-mail, values of a property).
 */
const widgetFilters = z.strictObject({
  lastDays: z.number().int().min(1).max(400).optional().describe('Period ending now: calendar days of the project time zone, today included (default 30; 1 = the last 24 hours)'),
  environment: z.enum(['prod', 'dev']).optional(),
}).optional();
const widgetTitle = z.string().min(1).max(200);
const widgetInput = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('trends'), title: widgetTitle, interval: z.enum(['hour', 'day', 'week']),
    series: z.array(z.strictObject({ event, math: z.enum(['total', 'unique']).optional() })).min(1).max(5),
    formula: z.string().max(100).optional().describe('Between series letters (A, B…), e.g. "A/B"'), filters: widgetFilters,
  }),
  z.strictObject({
    type: z.literal('funnel'), title: widgetTitle, steps: z.array(z.strictObject({ event })).min(2).max(10),
    windowSeconds: z.number().int().min(1).max(90 * 86400).optional().describe('Conversion window from the first step (default 14 days)'),
    order: z.enum(['strict', 'loose']).optional(), filters: widgetFilters,
  }),
  z.strictObject({
    type: z.literal('retention'), title: widgetTitle, startEvent: event, returnEvent: event, period: z.enum(['day', 'week']),
    periods: z.number().int().min(1).max(52).optional(), filters: widgetFilters,
  }),
]);
/** The saved query of a widget input: its analysis type, and its parameters as POST /analytics/<type> takes them. */
export function toWidget(w: z.infer<typeof widgetInput>): WidgetDto {
  const { type, title, ...params } = w;
  if (type === 'trends') return { type, title, params: { ...params, series: w.series.map((s, i) => ({ id: String.fromCharCode(65 + i), ...s })) } };
  return { type, title, params };
}

async function analysis(ctx: ToolCtx, type: QueryType, q: Record<string, unknown>, opts: { internal?: boolean } = {}) {
  const errors = await AnalyticsService.validateParams(type, q);
  if (errors.length) throw new BadRequestException(errors.join('; '));
  return ctx.analytics.run(ctx.t.projectId, type, q, ctx.t.orgId, { ...opts, tenant: ctx.t });
}

// shortcut: no breakdowns or property filters (breakdown values can be personal data), add them with a value allow-list if asked.
export const TOOLS: Tool[] = [
  {
    name: 'get_project_overview', write: false, resource: 'analytics',
    description: 'Key figures of the project for a period: page views, visitors, sessions, average session duration, bounce rate, daily series and top pages, sources, countries, browsers. Page paths are masked: only common route words are kept (/products/:param, /:param/settings), so an identifier in a URL never comes out.',
    input: { filters },
    run: async (ctx, a) => maskWebResult(await analysis(ctx, 'web', { filters: a.filters })),
  },
  {
    name: 'list_events', write: false, resource: 'analytics',
    description: 'Event names received in the period with their counts (default: last 7 days). Use these names in the other tools.',
    input: { lastDays: z.number().int().min(1).max(400).optional(), search: z.string().max(200).optional() },
    run: async (ctx, a) => {
      const s = await ctx.analytics.scope(ctx.t.projectId, ctx.t.orgId);
      return codeFields(await ctx.analytics.store.names(s, resolveFilters({ lastDays: a.lastDays ?? 7 }, s.tz), a.search, 200));
    },
  },
  {
    name: 'query_trends', write: false, resource: 'analytics',
    description: 'Event counts over time. math: total (events), unique (users), or sum/avg/min/max/p50/p90/p99 of a numeric property. Optional formula between series letters (A, B…), e.g. "A/B".',
    input: {
      interval: z.enum(['hour', 'day', 'week']),
      series: z.array(z.object({
        event, math: z.enum(['total', 'unique', 'sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99']).optional(), property: z.string().min(1).max(200).optional(),
      })).min(1).max(5),
      formula: z.string().max(100).optional(), compare: z.boolean().optional().describe('Also return the previous period'), filters,
    },
    run: async (ctx, a) => {
      const series: { id: string; event: string; math?: string; property?: string }[] = a.series.map((s: object, i: number) => ({ id: String.fromCharCode(65 + i), ...s }));
      const valued = series.filter((s) => s.math && s.math !== 'total' && s.math !== 'unique');
      for (const s of valued) checkValueProperty(s.property);
      // A formula would combine the raw values of the series before any suppression: not offered next to value statistics.
      if (valued.length && a.formula) throw new BadRequestException('formula cannot be combined with sum / avg / min / max / percentile series: use it with total and unique series');
      const res = await analysis(ctx, 'trends', { ...a, series });
      if (!valued.length) return codeFields(res);
      // Same query counting the events that carry the property: a point resting on fewer than MIN_GROUP of them is withheld.
      const counts = await analysis(ctx, 'trends', {
        interval: a.interval, filters: a.filters, compare: a.compare,
        series: series.map((s) => ({ id: s.id, event: s.event, math: 'total', ...(valued.includes(s) ? { properties: [{ key: s.property, op: 'gte', value: -1e300 }] } : {}) })),
      }, { internal: true }); // our filter ("carries the property"), not the agent's: allowed under a role without personal data
      return codeFields(suppressSmallGroups(res, counts, new Set(valued.map((s) => s.id))));
    },
  },
  {
    name: 'query_funnel', write: false, resource: 'analytics',
    description: 'Conversion between 2 to 10 ordered events (users reaching each step). When the project has set up revenue, each group also carries revenue: { buyers, purchases, amounts } of the people who reach the last step. Amounts are null for fewer than 5 buyers or several currencies.',
    input: {
      steps: z.array(z.object({ event })).min(2).max(10),
      windowSeconds: z.number().int().min(1).max(90 * 86400).optional().describe('Conversion window from the first step (default 14 days)'),
      order: z.enum(['strict', 'loose']).optional(), filters,
    },
    run: async (ctx, a) => codeFields(suppressFewBuyers(await analysis(ctx, 'funnel', a))),
  },
  {
    name: 'query_retention', write: false, resource: 'analytics',
    description: 'Cohorts of users by their first startEvent, and the share doing returnEvent in each following day or week.',
    input: { startEvent: event, returnEvent: event, period: z.enum(['day', 'week']), periods: z.number().int().min(1).max(52).optional(), filters },
    run: async (ctx, a) => codeFields(await analysis(ctx, 'retention', a)),
  },
  {
    name: 'query_paths', write: false, resource: 'analytics',
    description: 'Most common page sequences in sessions (entries, exits, transitions). startPath / endPath are patterns made of whole route segments: a route word (/products, /settings, /checkout...), :param or * for any one segment, ** for any number, e.g. /products/*, /:param/settings. A segment that is a name or an id is refused (the counts would reveal what the answer masks). Paths in the answer are masked: only common route words are kept (/products/:param), any other segment becomes :param. Rows merged by the masking may count too little when a list was full: the answer then says approximate: true.',
    input: {
      startPath: z.string().max(300).optional(), endPath: z.string().max(300).optional(),
      steps: z.number().int().min(2).max(10).optional(), limit: z.number().int().min(1).max(PATHS_MAX_LIMIT).optional(), filters,
    },
    run: async (ctx, a) => {
      // Refused before any query: every pattern of the call must be made of route words (see pathPattern).
      const q = { ...a, startPath: pathPattern(a.startPath, 'startPath'), endPath: pathPattern(a.endPath, 'endPath') };
      if (a.groupPatterns !== undefined) q.groupPatterns = (Array.isArray(a.groupPatterns) ? a.groupPatterns : [a.groupPatterns]).map((g: unknown) => pathPattern(g, 'groupPatterns'));
      return maskPathsResult(await analysis(ctx, 'paths', q), a.limit ?? PATHS_DEFAULT_LIMIT);
    },
  },
  {
    name: 'list_errors', write: false, resource: 'errors',
    description: 'JavaScript / app errors grouped by fingerprint, with occurrence counts and versions (no user identifiers). Returns { items, truncated, nextCursor }: when truncated is true (more groups than limit, default 25, max 100), call again with cursor = nextCursor to get the next ones, or narrow with status.',
    input: {
      status: z.enum(['open', 'resolved', 'ignored', 'regressed']).optional(),
      sort: z.enum(['lastSeen', 'firstSeen', 'count', 'people']).optional().describe('people: most people affected first'), limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().max(200).regex(/^[A-Za-z0-9_-]+$/).optional().describe('nextCursor of the previous answer (same status and sort)'),
    },
    run: async (ctx, a) => {
      const page = await ctx.issues.list(ctx.t.projectId, { status: a.status, sort: a.sort, limit: a.limit ?? 25, cursor: a.cursor });
      return paged(page.items.map(issueView), page.nextCursor);
    },
  },
  {
    name: 'list_flags', write: false, resource: 'flags',
    description: 'Feature flags with their state, rollout percentage and variants (targeting rules are not returned). Returns { items, truncated, nextCursor }: when truncated is true (more flags than limit, default 100, max 500), call again with cursor = nextCursor, or narrow with environment and search.',
    input: {
      environment: z.enum(['prod', 'dev']).optional(), search: z.string().min(1).max(100).optional(), limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).max(300).optional().describe('nextCursor of the previous answer (same environment, search and limit)'),
    },
    run: async (ctx, a) => {
      const page = await ctx.flags.list(ctx.t.projectId, { environment: a.environment, q: a.search, cursor: a.cursor, limit: a.limit ?? 100 });
      return paged(page.items.map(flagView), page.nextCursor);
    },
  },
  {
    name: 'get_experiment_results', write: false, resource: 'experiments',
    description: 'Without experimentId: the experiments of the project. With it: per-variant exposures, conversions, significance and probability of being best. An experiment on revenue has analysis: null and its figures in revenue instead: exposed people, buyers, revenue per exposed person and the comparison with the control (Welch\'s t-test); the amounts of a variant with fewer than 5 buyers are null.',
    input: { experimentId: z.uuid().optional() },
    run: async (ctx, a) => a.experimentId
      ? codeFields(suppressFewBuyers(await ctx.experiments.results(ctx.t.orgId, ctx.t.projectId, a.experimentId)))
      : (await ctx.experiments.list(ctx.t.orgId, ctx.t.projectId)).map((e) => ({ id: e.id, name: text(e.name), status: e.status, flagKey: e.flag?.key ? code(e.flag.key) : null, startedAt: e.startedAt, endedAt: e.endedAt })),
  },
  {
    name: 'install_check', write: false, resource: 'analytics',
    description: 'Checks the SDK installation: public key, allowed origin, consent banner, first event received; each failing check carries its fix.',
    input: { origin: z.url().max(200).optional().describe('Site origin to test, e.g. https://www.example.com') },
    run: (ctx, a) => ctx.ingest.doctor(ctx.req, ctx.publicKey, a.origin),
  },
  {
    name: 'list_cohorts', write: false, resource: 'cohorts',
    description: 'Cohorts (groups of visitors defined by rules or a fixed list) with their kind and size. Rules and members are not returned.',
    input: {},
    run: async (ctx) => (await ctx.cohorts.list(ctx.t.orgId, ctx.t.projectId)).map(cohortView),
  },
  {
    name: 'list_dashboards', write: false, resource: 'dashboards',
    description: 'Dashboards of the project with the title and analysis type of each widget (the queries behind them are not returned).',
    input: {},
    run: async (ctx) => (await ctx.dashboards.list(ctx.t.orgId, ctx.t.projectId)).map(dashboardView),
  },
  {
    name: 'list_annotations', write: false, resource: 'dashboards',
    description: `Dated notes the team pinned on the charts (releases, campaigns, incidents), oldest first. Default: last 90 days. Returns { items, truncated }: at most ${ANNOTATIONS_LIMIT} notes come back, and truncated is true when there may be more: call again with dateFrom set to the ts of the last note (dateFrom is inclusive: that note comes back first, skip it by id), or narrow the period. If a whole page of ${ANNOTATIONS_LIMIT} notes shares one ts, dateFrom cannot move past it and no window containing that ts returns less: this cannot be paged, so report the list as incomplete.`,
    input: { dateFrom: z.iso.datetime().optional(), dateTo: z.iso.datetime().optional().describe('Exclusive upper bound (default: no bound)') },
    run: async (ctx, a) => {
      const rows = await ctx.dashboards.annotations(ctx.t.orgId, ctx.t.projectId, a.dateFrom ?? new Date(Date.now() - 90 * 86_400_000).toISOString(), a.dateTo);
      return { items: rows.map(annotationView), truncated: rows.length >= ANNOTATIONS_LIMIT };
    },
  },
  ...RESULT_TOOLS,
  {
    name: 'summarize_session', write: false, resource: 'sessions', optIn: true, sideEffects: true, needs: ['view_replays'],
    description: 'AI summary of one session replay, built from its anonymized events (not the video): summary, user intent, outcome (success/failure/unclear), friction points, steps to reproduce when a bug was seen, and timeline segments (ms, good/bad/neutral). Returns the stored summary unless regenerate is true or none exists; generating one counts against the organization\'s monthly AI summary allowance. No user identifier is returned or sent to the model.',
    input: {
      sessionId: z.string().min(1).max(200).describe('Session id, as in the dashboard URL /sessions/<id>'),
      regenerate: z.boolean().optional().describe('Generate again even if a summary exists (counts against the monthly allowance)'),
      lang: z.enum(['fr', 'en']).optional().describe('Language of a newly generated summary (default en)'),
    },
    run: async (ctx, a) => {
      if (!ctx.summarizer) return { status: 'not_available', message: 'AI session summaries are part of the ai_replay module, which this instance does not have' };
      await ctx.gate.assert(ctx.t.orgId, 'ai_replay');
      const cur = await ctx.summarizer.get(ctx.t.orgId, ctx.t.projectId, a.sessionId);
      const keep = (cur.status === 'ready' && !a.regenerate) || cur.status === 'not_configured';
      const state = keep ? cur : await ctx.summarizer.generate(ctx.t.orgId, ctx.t.projectId, a.sessionId, a.lang ?? 'en');
      if (state.status !== 'ready') return { status: 'not_configured', message: 'AI summaries are not configured on this instance: the operator sets ANTHROPIC_API_KEY on the server' };
      return summaryView(state.summary);
    },
  },
  {
    name: 'toggle_flag', write: true, resource: 'flags',
    description: 'Sets a feature flag on (active: true) or off (active: false). "active" is required: the call is idempotent, so repeating it after a timeout cannot undo it. Production flags stay reserved to admins in the dashboard.',
    input: { flagId: z.uuid(), active: z.boolean().describe('The state the flag must have afterwards') },
    run: async (ctx, a) => flagView(await ctx.flags.toggle(ctx.t, ctx.t.projectId, a.flagId, a.active)),
  },
  {
    name: 'set_flag_rollout', write: true, resource: 'flags',
    description: 'Sets the rollout percentage (0..100) of a feature flag. Production flags stay reserved to admins in the dashboard.',
    input: { flagId: z.uuid(), rolloutPercent: z.number().min(0).max(100) },
    run: async (ctx, a) => flagView(await ctx.flags.update(ctx.t, ctx.t.projectId, a.flagId, { rolloutPercent: a.rolloutPercent }, 'flag.rollout')),
  },
  {
    name: 'set_issue_status', write: true, resource: 'errors',
    description: 'Resolves, ignores or reopens an error group. Resolving pins the version (default: latest seen): only a newer version reopens it.',
    input: { issueId: z.uuid(), status: z.enum(['open', 'resolved', 'ignored']), resolvedVersion: z.string().min(1).max(100).optional().describe('With "resolved": the version the fix ships in') },
    run: async (ctx, a) => issueView(await ctx.issues.setStatus(ctx.t, ctx.t.projectId, a.issueId, { status: a.status, resolvedVersion: a.resolvedVersion })),
  },
  {
    name: 'create_annotation', write: true, resource: 'dashboards',
    description: 'Pins a dated note on the charts, e.g. a release or a campaign start. Not a place for personal data: the text is shown to the whole team.',
    input: { text: z.string().min(1).max(500), ts: z.iso.datetime().optional().describe('When it happened (default now)') },
    run: async (ctx, a) => {
      return annotationView(await ctx.dashboards.addAnnotationAudited(ctx.t.orgId, ctx.t.projectId, ctx.t.principal, { ts: a.ts ?? new Date().toISOString(), text: a.text }, 'mcp'));
    },
  },
  {
    name: 'create_dashboard', write: true, resource: 'dashboards',
    description: 'Creates a dashboard, optionally with up to 10 widgets: trends (event counts over time), funnel (conversion between ordered events) or retention. A funnel is saved this way: as a funnel widget of a dashboard. Widgets take the same parameters as query_trends, query_funnel and query_retention, without property filters or breakdowns. Not idempotent: after a timeout, call list_dashboards before trying again, or you may create the dashboard twice.',
    input: { name: z.string().min(1).max(100), widgets: z.array(widgetInput).max(10).optional() },
    run: async (ctx, a) => dashboardView(await ctx.dashboards.createAudited(ctx.t.orgId, ctx.t.projectId, ctx.t.principal, { name: a.name, widgets: (a.widgets ?? []).map(toWidget) }, 'mcp')),
  },
  {
    name: 'add_dashboard_widget', write: true, resource: 'dashboards',
    description: `Adds one widget (trends, funnel or retention, same parameters as in create_dashboard) at the end of a dashboard (ids from list_dashboards). A dashboard holds at most ${DASHBOARD_WIDGETS_MAX} widgets. Not idempotent: after a timeout, check list_dashboards before trying again.`,
    input: { dashboardId: z.uuid(), widget: widgetInput },
    run: async (ctx, a) => dashboardView(await ctx.dashboards.addWidgetAudited(ctx.t.orgId, ctx.t.projectId, a.dashboardId, ctx.t.principal, toWidget(a.widget), 'mcp')),
  },
  {
    name: 'create_cohort', write: true, resource: 'cohorts',
    description: 'Creates a dynamic cohort of visitors from event rules ("did event X at least N times in the last D days"), recomputed every hour. Rules on person traits, property filters and fixed member lists are not offered here (they name or single out people): an admin adds them in the dashboard. Not idempotent: after a timeout, call list_cohorts before trying again.',
    input: {
      name: z.string().min(1).max(100),
      match: z.enum(['all', 'any']).describe('all: every rule must hold; any: one is enough'),
      rules: z.array(z.strictObject({
        event, days: z.number().int().min(1).max(400).describe('Look-back window in days'),
        countOp: z.enum(['gte', 'gt', 'eq', 'lte', 'lt']).optional().describe('Default gte'), count: z.number().int().min(1).max(1_000_000).optional().describe('Default 1'),
      })).min(1).max(20),
    },
    run: async (ctx, a) => {
      const definition = { match: a.match, rules: a.rules.map((r: object) => ({ type: 'event', ...r })) };
      const dto = { name: a.name, kind: 'dynamic' as const, definition };
      const errors = await validationErrors(CreateCohortDto, dto);
      if (errors.length) throw new BadRequestException(errors.join('; '));
      const c = await ctx.cohorts.create(ctx.t.orgId, ctx.t.projectId, dto as CreateCohortDto, ctx.t.principal);
      // The size comes with the list (members are counted there): read it back once the first computation ran.
      const listed = (await ctx.cohorts.list(ctx.t.orgId, ctx.t.projectId)).find((x) => x.id === c.id);
      return cohortView(listed ?? { ...c, memberCount: 0 });
    },
  },
  {
    name: 'create_flag', write: true, resource: 'flags',
    description: 'Creates a development feature flag (environment dev), off unless active is true, served to rolloutPercent % of visitors (default 100). Production flags and targeting rules stay reserved to admins in the dashboard. The key is unique per environment: a second call with the same key is refused, so a retry cannot create a duplicate.',
    input: {
      key: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/).describe('1..100 characters of A-Z a-z 0-9 _ . : -'),
      name: z.string().max(200).optional(), description: z.string().max(2000).optional(),
      active: z.boolean().optional(), rolloutPercent: z.number().min(0).max(100).optional(),
    },
    run: async (ctx, a) => {
      const dto = { key: a.key, environment: 'dev' as const, name: a.name, description: a.description, active: a.active ?? false, rolloutPercent: a.rolloutPercent };
      const errors = await validationErrors(CreateFlagDto, dto);
      if (errors.length) throw new BadRequestException(errors.join('; '));
      return flagView(await ctx.flags.create(ctx.t, ctx.t.projectId, dto as CreateFlagDto));
    },
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

export interface McpSettings { mcpEnabled: boolean; mcpTools: string[]; mcpWrite: boolean }

/** Capability a write tool needs, by area: the same one as the REST routes of that area (module custom_roles). */
const WRITE_CAPABILITY: Partial<Record<Resource, Capability>> = {
  flags: 'manage_flags', experiments: 'manage_experiments', cohorts: 'manage_cohorts', dashboards: 'edit_dashboards', errors: 'manage_issues',
};
/** Capabilities a tool needs. Read tools return aggregates and configuration only (never person-level data), so they need none. */
export const toolCapabilities = (t: Pick<Tool, 'write' | 'resource' | 'needs'>): Capability[] => {
  const c = t.write ? WRITE_CAPABILITY[t.resource] : undefined;
  return [...(c ? [c] : []), ...(t.needs ?? [])];
};

/**
 * Tools a key may list and call: MCP on, tool in the allow-list, a scope for the tool's resource, and for writes the project switch
 * too. When the member who created the key has a custom role, the key gets no tool that role would refuse on the REST API: writes need
 * the effective role to reach member, and every capability the tool needs must be kept.
 */
export const allowedTools = (p: McpSettings, scopes: string[] = [], access?: { role?: Role; restriction?: Restriction | null }) =>
  p.mcpEnabled
    ? TOOLS.filter((t) => p.mcpTools.includes(t.name)
      && (t.write ? p.mcpWrite && hasScope(scopes, 'write', t.resource) : hasScope(scopes, 'read', t.resource))
      && (!t.write || !access?.role || ROLE_RANK[access.role] >= ROLE_RANK.member)
      && !toolCapabilities(t).some((c) => access?.restriction?.removed.includes(c)))
    : [];
