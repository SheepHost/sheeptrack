import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';
import { resolveFilters } from '../analytics/analytics.service.js';
import { hasScope } from '../auth/scopes.js';
import type { Tool, ToolCtx } from './tools.js';

/** Plain-language guide an agent can read once: what the data is, what never leaves, which tools this key has. */
export function guideText(tools: Tool[]): string {
  const rows = tools.map((t) => `- \`${t.name}\`${t.write ? ' (writes)' : ''}: ${t.description}`);
  return [
    '# SheepTrack for agents',
    'SheepTrack is a self-hosted product analytics tool: events, funnels, session replays, feature flags, experiments and error tracking for one project.',
    '',
    '## What you get',
    'Aggregates and configuration only. There are no visitor identifiers, e-mails, typed values, replays, targeting rules or stack traces in any answer, and none is needed to answer product questions.',
    ...(tools.some((t) => t.name === 'get_project_overview' || t.name === 'query_paths')
      ? ['Page paths keep only common route words (`/products/:param`, `/:param/settings`, `/pricing`): any other segment, the first included, is replaced by `:param`, so an identifier or a username in a URL never comes out. Rows that become the same path are added up (visitors may then be counted twice). Mobile screen names are kept, minus identifier shapes. The lists are cut at their size limit BEFORE masking, so when rows were merged and a list was full, the answer says `approximate: true` with a `note`: a merged row can then count too little (quote it as "at least"); totals stay exact. `utm` sources, campaigns, mediums, terms and contents are redacted the same way. Paths you pass in `startPath` / `endPath` are made of whole route segments, `:param` or `*` (`/products/*`, `/:param/settings`): any other segment is refused, since a count for `/u/a*` would spell out a masked name.']
      : []),
    'Numbers you quote must come from a tool result of this conversation. Say so when a tool is missing or returns nothing instead of estimating.',
    '',
    '## Good habits',
    ...(tools.some((t) => t.name === 'list_events') ? ['- Start with `list_events`: event names are free-form and differ per project.'] : []),
    '- Use a period (`lastDays`, or `dateFrom` / `dateTo`) on every analysis; the default is the last 30 days.',
    ...(tools.some((t) => ['list_errors', 'list_flags', 'list_annotations'].includes(t.name))
      ? ['- A list answer is `{ items, truncated }`. When `truncated` is true there are more items than were returned: do not conclude from a partial list. Pass `nextCursor` back as `cursor` (errors, flags) or narrow the period (annotations), and say so if you stop early.']
      : []),
    ...(tools.some((t) => t.name === 'toggle_flag') ? ['- `toggle_flag` takes the state the flag must end in (`active: true` or `false`), never an inversion: repeating the call after a timeout changes nothing more.'] : []),
    ...(tools.some((t) => t.write) ? ['- A write tool changes the live product. Say what you are about to change and ask when the request was not explicit.'] : []),
    '',
    '## Tools available to this key',
    ...(rows.length ? rows : ['- none: ask an admin to allow tools in Settings > AI agents (MCP).']),
  ].join('\n');
}

interface PromptDef { name: string; title: string; description: string; needs: string[]; args?: z.ZodRawShape; text(a: Record<string, string | undefined>): string }

const PROMPTS: PromptDef[] = [
  {
    name: 'weekly_digest', title: 'Weekly digest', needs: ['get_project_overview', 'list_errors'],
    description: 'Summary of the last 7 days against the 7 before: traffic, conversions, errors, notable changes.',
    text: () => 'Write a weekly digest of this SheepTrack project. Call get_project_overview for the last 7 days and for the 7 days before (use dateFrom and dateTo), list_errors (status open, sorted by count) and, if available, list_annotations and list_flags. '
      + 'Report in at most 10 lines: visitors and sessions with the change in %, the top pages and sources, the errors that grew or are new, releases or flag changes that may explain it. Quote only numbers returned by the tools and say what you could not check.',
  },
  {
    name: 'investigate_errors', title: 'Investigate errors', needs: ['list_errors'],
    description: 'Rank the open error groups, spot regressions and say which to fix first.',
    text: () => 'Call list_errors for status open and for status regressed. Rank the groups by number of occurrences and recency, mention the versions where each appears, and recommend which two to fix first and why. '
      + 'If a group looks fixed, suggest resolving it (set_issue_status) but do not change anything without my confirmation.',
  },
  {
    name: 'review_funnel', title: 'Review a funnel', needs: ['query_funnel', 'list_events'],
    description: 'Run a funnel over ordered events and point at the biggest drop.',
    args: { steps: z.string().optional().describe('Event names separated by commas, in order. Leave empty to be proposed some.'), lastDays: z.string().optional().describe('Period in days (default 30)') },
    text: (a) => `Run query_funnel on the steps: ${a.steps?.trim() || '(none given: call list_events and propose the 3 to 5 most plausible steps first, then ask me to confirm)'}. Period: last ${a.lastDays?.trim() || '30'} days. `
      + 'Report conversion from the first step and between steps, name the biggest drop, and suggest two hypotheses to check with other tools. Do not invent numbers.',
  },
];

/** Resources and prompts next to the tools. Called per request, after the allowed tools are known. */
export function registerGuide(server: McpServer, ctx: ToolCtx, scopes: string[], tools: Tool[]): void {
  server.registerResource('guide', 'sheeptrack://guide', { title: 'SheepTrack guide', description: 'What the data is, what never leaves, and the tools this key can use.', mimeType: 'text/markdown' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guideText(tools) }] }));

  // Same data as list_events: it follows the admin's allow-list as well as the key's scopes.
  if (hasScope(scopes, 'read', 'analytics') && tools.some((t) => t.name === 'list_events')) {
    server.registerResource('events', 'sheeptrack://events', { title: 'Event names', description: 'Event names received in the last 7 days with their counts.', mimeType: 'application/json' },
      async (uri) => {
        const s = await ctx.analytics.scope(ctx.t.projectId, ctx.t.orgId);
        return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await ctx.analytics.store.names(s, resolveFilters({ lastDays: 7 }, s.tz), undefined, 200)) }] };
      });
  }

  const have = new Set(tools.map((t) => t.name));
  for (const p of PROMPTS.filter((x) => x.needs.every((n) => have.has(n)))) {
    // Without an argsSchema the SDK calls the handler with the request extras, not the arguments: only read them when declared.
    const messages = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });
    if (p.args) server.registerPrompt(p.name, { title: p.title, description: p.description, argsSchema: p.args }, (a: unknown) => messages(p.text((a ?? {}) as Record<string, string | undefined>)));
    else server.registerPrompt(p.name, { title: p.title, description: p.description }, () => messages(p.text({})));
  }
}
