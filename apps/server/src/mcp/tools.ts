import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import * as z from 'zod/v4';
import { hasScope, type Resource } from '../auth/scopes.js';
import { AnalyticsService, resolveFilters, type QueryType } from '../analytics/analytics.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import type { ExperimentsService } from '../experiments/experiments.service.js';
import type { FlagsService } from '../flags/flags.service.js';
import type { IngestService } from '../ingest/ingest.service.js';
import type { IssuesService } from '../issues/issues.service.js';
import type { ReplayAiService } from '../replay-ai/replay-ai.service.js';
import { redact } from '../replay-ai/timeline.js';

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
  replayAi: ReplayAiService;
}

export interface Tool {
  name: string;
  write: boolean;
  /** Area of the API the tool belongs to: a key needs `<resource>:read|write` or the `read`/`write` wildcard. */
  resource: Resource;
  /** Off in the default allow-list (cost, or data closer to a person): an admin ticks it in Settings > AI agents. */
  optIn?: boolean;
  /** Not a write (no write scope needed, gated by optIn) but not read-only either: it can store data and spend budget.
   *  Advertised to clients with readOnlyHint false. */
  sideEffects?: boolean;
  description: string;
  input: z.ZodRawShape;
  run(ctx: ToolCtx, args: any): Promise<unknown>;
}

// ---- output shaping: aggregates and configuration only, never person-level data ----

/** Flag rules (filters) and payloads can hold e-mails or id lists: only the switch, rollout and variant weights leave. */
export const flagView = (f: { id: string; key: string; name: string; environment: string; active: boolean; effectiveActive?: boolean; rolloutPercent: number; variants: unknown; updatedAt: Date }) => ({
  id: f.id, key: f.key, name: f.name, environment: f.environment, active: f.active, effectiveActive: f.effectiveActive ?? f.active,
  rolloutPercent: f.rolloutPercent,
  variants: Array.isArray(f.variants) ? f.variants.map((v: { key?: unknown; weight?: unknown }) => ({ key: v.key, weight: v.weight })) : null,
  updatedAt: f.updatedAt,
});

/** Issue groups carry counts and versions; occurrences (distinct ids, sessions, stacks) are left out. */
export const issueView = (i: { id: string; title: string; status: string; count: bigint | number; firstSeen: Date; lastSeen: Date; lastVersion: string | null }) => ({
  id: i.id, title: i.title, status: i.status, count: Number(i.count), firstSeen: i.firstSeen, lastSeen: i.lastSeen, lastVersion: i.lastVersion,
});

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? redact(v) : '');

/** Session summary for agents: texts, outcome and segments only (no distinct id, no URL with parameters: the summary is
 *  built from anonymised events). Model text is redacted again on the way out, for rows stored before the guard existed. */
export const summaryView = (s: { summary: string; intent: string; outcome: string; frictions: unknown; reproSteps: unknown; segments: unknown; createdAt: Date }) => ({
  summary: text(s.summary), intent: text(s.intent), outcome: s.outcome,
  frictions: list(s.frictions).map((f) => ({ t: (f as { t?: unknown }).t, text: text((f as { text?: unknown }).text) })),
  reproSteps: list(s.reproSteps).map(text),
  segments: list(s.segments).map((g) => { const x = g as Record<string, unknown>; return { startMs: x.startMs, endMs: x.endMs, tone: x.tone, label: text(x.label) }; }),
  generatedAt: s.createdAt,
});

// ---- input schemas (the DTOs stay authoritative: validateParams runs on every analysis) ----

const filters = z.object({
  lastDays: z.number().int().min(1).max(400).optional().describe('Period ending now, in days (default 30)'),
  dateFrom: z.iso.datetime().optional(),
  dateTo: z.iso.datetime().optional().describe('Exclusive upper bound (default now)'),
  environment: z.enum(['prod', 'dev']).optional(),
}).optional();
const event = z.string().min(1).max(200);

async function analysis(ctx: ToolCtx, type: QueryType, q: Record<string, unknown>) {
  const errors = await AnalyticsService.validateParams(type, q);
  if (errors.length) throw new BadRequestException(errors.join('; '));
  return ctx.analytics.run(ctx.t.projectId, type, q, ctx.t.orgId);
}

// shortcut: no breakdowns or property filters (breakdown values can be personal data), add them with a value allow-list if asked.
export const TOOLS: Tool[] = [
  {
    name: 'get_project_overview', write: false, resource: 'analytics',
    description: 'Key figures of the project for a period: page views, visitors, sessions, average session duration, bounce rate, daily series and top pages, sources, countries, browsers.',
    input: { filters },
    run: (ctx, a) => analysis(ctx, 'web', { filters: a.filters }),
  },
  {
    name: 'list_events', write: false, resource: 'analytics',
    description: 'Event names received in the period with their counts (default: last 7 days). Use these names in the other tools.',
    input: { lastDays: z.number().int().min(1).max(400).optional(), search: z.string().max(200).optional() },
    run: async (ctx, a) => ctx.analytics.store.names(await ctx.analytics.scope(ctx.t.projectId, ctx.t.orgId), resolveFilters({ lastDays: a.lastDays ?? 7 }), a.search, 200),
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
    run: (ctx, a) => analysis(ctx, 'trends', { ...a, series: a.series.map((s: object, i: number) => ({ id: String.fromCharCode(65 + i), ...s })) }),
  },
  {
    name: 'query_funnel', write: false, resource: 'analytics',
    description: 'Conversion between 2 to 10 ordered events (users reaching each step).',
    input: {
      steps: z.array(z.object({ event })).min(2).max(10),
      windowSeconds: z.number().int().min(1).max(90 * 86400).optional().describe('Conversion window from the first step (default 14 days)'),
      order: z.enum(['strict', 'loose']).optional(), filters,
    },
    run: (ctx, a) => analysis(ctx, 'funnel', a),
  },
  {
    name: 'query_retention', write: false, resource: 'analytics',
    description: 'Cohorts of users by their first startEvent, and the share doing returnEvent in each following day or week.',
    input: { startEvent: event, returnEvent: event, period: z.enum(['day', 'week']), periods: z.number().int().min(1).max(52).optional(), filters },
    run: (ctx, a) => analysis(ctx, 'retention', a),
  },
  {
    name: 'query_paths', write: false, resource: 'analytics',
    description: 'Most common page sequences in sessions (entries, exits, transitions). Paths accept globs such as /products/*.',
    input: {
      startPath: z.string().max(300).optional(), endPath: z.string().max(300).optional(),
      steps: z.number().int().min(2).max(10).optional(), limit: z.number().int().min(1).max(200).optional(), filters,
    },
    run: (ctx, a) => analysis(ctx, 'paths', a),
  },
  {
    name: 'list_errors', write: false, resource: 'errors',
    description: 'JavaScript / app errors grouped by fingerprint, with occurrence counts and versions (no user identifiers).',
    input: {
      status: z.enum(['open', 'resolved', 'ignored', 'regressed']).optional(),
      sort: z.enum(['lastSeen', 'firstSeen', 'count']).optional(), limit: z.number().int().min(1).max(100).optional(),
    },
    run: async (ctx, a) => (await ctx.issues.list(ctx.t.projectId, { status: a.status, sort: a.sort, limit: a.limit ?? 25 })).items.map(issueView),
  },
  {
    name: 'list_flags', write: false, resource: 'flags',
    description: 'Feature flags with their state, rollout percentage and variants (targeting rules are not returned).',
    input: { environment: z.enum(['prod', 'dev']).optional(), search: z.string().min(1).max(100).optional() },
    run: async (ctx, a) => (await ctx.flags.list(ctx.t.projectId, { environment: a.environment, q: a.search })).map(flagView),
  },
  {
    name: 'get_experiment_results', write: false, resource: 'experiments',
    description: 'Without experimentId: the experiments of the project. With it: per-variant exposures, conversions, significance and probability of being best.',
    input: { experimentId: z.uuid().optional() },
    run: async (ctx, a) => a.experimentId
      ? ctx.experiments.results(ctx.t.orgId, ctx.t.projectId, a.experimentId)
      : (await ctx.experiments.list(ctx.t.orgId, ctx.t.projectId)).map((e) => ({ id: e.id, name: e.name, status: e.status, flagKey: e.flag?.key ?? null, startedAt: e.startedAt, endedAt: e.endedAt })),
  },
  {
    name: 'install_check', write: false, resource: 'analytics',
    description: 'Checks the SDK installation: public key, allowed origin, consent banner, first event received; each failing check carries its fix.',
    input: { origin: z.url().max(200).optional().describe('Site origin to test, e.g. https://www.example.com') },
    run: (ctx, a) => ctx.ingest.doctor(ctx.req, ctx.publicKey, a.origin),
  },
  {
    name: 'summarize_session', write: false, resource: 'sessions', optIn: true, sideEffects: true,
    description: 'AI summary of one session replay, built from its events (not the video): summary, user intent, outcome (success/failure/unclear), friction points, steps to reproduce when a bug was seen, and timeline segments (ms, good/bad/neutral). Returns the stored summary unless regenerate is true. No user identifier is returned or sent to the model.',
    input: {
      sessionId: z.string().min(1).max(200).describe('Session id, as in the dashboard URL /sessions/<id>'),
      regenerate: z.boolean().optional().describe('Generate again even if a summary exists (counts against the per-project AI limit)'),
      lang: z.enum(['fr', 'en']).optional().describe('Language of a newly generated summary (default en)'),
    },
    run: async (ctx, a) => {
      const cur = await ctx.replayAi.get(ctx.t.orgId, ctx.t.projectId, a.sessionId);
      const state = cur.status === 'ready' && !a.regenerate ? cur : await ctx.replayAi.generate(ctx.t.orgId, ctx.t.projectId, a.sessionId, a.lang ?? 'en');
      if (state.status !== 'ready') return { status: 'not_configured', message: 'AI summaries are not configured: add an Anthropic API key in Organization > AI (or ANTHROPIC_API_KEY on the instance)' };
      return summaryView(state.summary);
    },
  },
  {
    name: 'toggle_flag', write: true, resource: 'flags',
    description: 'Switches a feature flag on or off (inverts it when "active" is omitted). Production flags stay reserved to admins in the dashboard.',
    input: { flagId: z.uuid(), active: z.boolean().optional() },
    run: async (ctx, a) => flagView(await ctx.flags.toggle(ctx.t, ctx.t.projectId, a.flagId, a.active)),
  },
  {
    name: 'set_flag_rollout', write: true, resource: 'flags',
    description: 'Sets the rollout percentage (0..100) of a feature flag. Production flags stay reserved to admins in the dashboard.',
    input: { flagId: z.uuid(), rolloutPercent: z.number().min(0).max(100) },
    run: async (ctx, a) => flagView(await ctx.flags.update(ctx.t, ctx.t.projectId, a.flagId, { rolloutPercent: a.rolloutPercent }, 'flag.rollout')),
  },
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

export interface McpSettings { mcpEnabled: boolean; mcpTools: string[]; mcpWrite: boolean }

/** Tools a key may list and call: MCP on, tool in the allow-list, a scope for the tool's resource, and for writes the project switch too. */
export const allowedTools = (p: McpSettings, scopes: string[] = []) =>
  p.mcpEnabled
    ? TOOLS.filter((t) => p.mcpTools.includes(t.name) && (t.write ? p.mcpWrite && hasScope(scopes, 'write', t.resource) : hasScope(scopes, 'read', t.resource)))
    : [];
