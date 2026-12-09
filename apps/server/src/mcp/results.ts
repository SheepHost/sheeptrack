import { BadRequestException } from '@nestjs/common';
import * as z from 'zod/v4';
import { redact } from '../core/timeline.js';
import { maskPath, maskPathsResult, maskWebResult, pathPattern } from './mask.js';
import { allowedBreakdownValue, BREAKDOWN_VALUES } from './breakdown-values.js';
import type { Tool } from './tools.js';

// Dashboard and heatmap results for agents. Same rule as the other tools (docs/TODO.md, "Personal data rule (AI)"): aggregated
// figures only. A widget is a saved analysis, so its result is shaped by its type; whatever carries a property value (a breakdown)
// only leaves for properties on an allow-list, and its values only when they are on the closed list of that property (breakdown-values.ts).
// A value off the list is replaced by a placeholder and counted; anything else is withheld, and the answer says so.

/** Properties a breakdown may split by: a small set of values typed by the browser or the platform, never by a person. */
export const BREAKDOWN_ALLOW: ReadonlySet<string> = new Set(BREAKDOWN_VALUES.keys());
/** Analyses whose rows hold property values or labels that cannot be bounded: not available through MCP. */
const WITHHELD_TYPES: Record<string, string> = {
  correlation: 'its rows list property values of the people in the funnel',
  attribution: 'its rows are labels typed by whoever builds the links',
};

const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown) => (typeof v === 'string' ? redact(v) : '');

export interface Withheld { withheld: true; reason: string }
const withheld = (reason: string): Withheld => ({ withheld: true, reason });

/** Rewrites the breakdown value of each group: a value off the property's list becomes the placeholder; returns how many were replaced. */
function sanitize<T extends Record<string, unknown>>(rows: T[], property: string): { rows: T[]; replaced: number } {
  let replaced = 0;
  const out = rows.map((r) => {
    const v = allowedBreakdownValue(property, r.breakdown);
    if (v.replaced) replaced++;
    return v.value === r.breakdown ? r : { ...r, breakdown: v.value };
  });
  return { rows: out, replaced };
}
const replacedNote = (replaced: number) => (replaced ? { replacedGroups: replaced, note: 'Some breakdown values were replaced by "(other)": only known browser, system, platform and country values are shown, never free text.' } : {});

function trendsSeries(series: unknown[], property: string | undefined): { out: unknown[]; replaced: number } {
  const { rows, replaced } = property === undefined ? { rows: series.filter(rec), replaced: 0 } : sanitize(series.filter(rec), property);
  return { out: rows.map((s) => ({ ...s, label: text(s.label) })), replaced };
}

function funnelGroups(groups: unknown[], property: string | undefined): { out: unknown[]; replaced: number } {
  const { rows, replaced } = property === undefined ? { rows: groups.filter(rec), replaced: 0 } : sanitize(groups.filter(rec), property);
  return { out: rows, replaced };
}

/** Result of one widget as an agent may see it. `params` are the widget's saved parameters (never returned). */
export function shapeWidgetResult(type: string, params: unknown, result: unknown): unknown {
  const p = rec(params) ? params : {};
  if (type in WITHHELD_TYPES) return withheld(`${type} is not available through MCP: ${WITHHELD_TYPES[type]}. Open the dashboard to read it.`);
  const bd = rec(p.breakdown) ? p.breakdown : undefined;
  const property = bd ? String(bd.property) : undefined;
  if (bd && !BREAKDOWN_ALLOW.has(String(bd.property))) {
    return withheld(`this widget splits by a property ("${text(bd.property).slice(0, 60)}") whose values are not on the allow-list (${[...BREAKDOWN_ALLOW].join(', ')}). Open the dashboard to read it.`);
  }
  if (!rec(result)) return withheld('empty result');
  switch (type) {
    case 'web': return maskWebResult(result);
    case 'paths': return maskPathsResult(result, typeof p.limit === 'number' ? p.limit : undefined);
    case 'trends': {
      const cur = trendsSeries(arr(result.series), property);
      const prev = rec(result.previous) ? trendsSeries(arr(result.previous.series), property) : undefined;
      const formula = rec(result.formula) ? { ...result.formula, label: text(result.formula.label) } : undefined;
      return {
        ...result, series: cur.out, ...(formula ? { formula } : {}),
        ...(prev ? { previous: { ...(result.previous as object), series: prev.out, ...(rec(result.previous) && rec(result.previous.formula) ? { formula: { ...result.previous.formula, label: text(result.previous.formula.label) } } : {}) } } : {}),
        ...replacedNote(cur.replaced + (prev?.replaced ?? 0)),
      };
    }
    case 'funnel': {
      const cur = funnelGroups(arr(result.groups), property);
      const prev = rec(result.previous) ? funnelGroups(arr(result.previous.groups), property) : undefined;
      return { ...result, groups: cur.out, ...(prev ? { previous: { ...(result.previous as object), groups: prev.out } } : {}), ...replacedNote(cur.replaced + (prev?.replaced ?? 0)) };
    }
    case 'retention': case 'lifecycle': case 'stickiness': return result; // dates and counts only
    default: return withheld(`${type} is not available through MCP`);
  }
}

/** Cap on the click bins of a heatmap answer: the grid has up to 5000 of them, the busiest say it all. */
export const HEATMAP_BINS_DEFAULT = 50;
export const HEATMAP_BINS_MAX = 200;

/** Pages with heatmap data: patterns masked like every other path, rows that merge are added up. */
export function maskHeatmapPages(rows: { urlPattern: string; clicks: number; pageViewsWithScroll: number }[]) {
  const by = new Map<string, { urlPattern: string; clicks: number; pageViewsWithScroll: number }>();
  for (const r of rows) {
    const k = maskPath(r.urlPattern);
    const cur = by.get(k);
    if (cur) { cur.clicks += r.clicks; cur.pageViewsWithScroll += r.pageViewsWithScroll; } else by.set(k, { urlPattern: k, clicks: r.clicks, pageViewsWithScroll: r.pageViewsWithScroll });
  }
  return [...by.values()].sort((a, b) => b.clicks - a.clicks || a.urlPattern.localeCompare(b.urlPattern));
}

const period = { dateFrom: z.iso.datetime().optional(), dateTo: z.iso.datetime().optional().describe('Exclusive upper bound (default now)') };
const DEVICES = z.enum(['desktop', 'mobile']);

export const RESULT_TOOLS: Tool[] = [
  {
    name: 'get_dashboard_results', write: false, resource: 'dashboards', optIn: true,
    description: 'Runs the widgets of one dashboard (ids from list_dashboards) and returns each result: { id, title, type, result }. Same masking as the analysis tools: page paths keep only route words, no identifiers. A widget that splits by a property is answered only for browser, country, os and platform, and only with known values (other values show as "(other)"); any other widget of that kind, and the correlation and attribution analyses, come back as { withheld: true, reason } instead of a result. A widget that fails reports its error and the others still run.',
    input: { dashboardId: z.uuid() },
    run: async (ctx, a) => {
      const d = await ctx.dashboards.get(ctx.t.orgId, ctx.t.projectId, a.dashboardId);
      const widgets = (Array.isArray(d.widgets) ? d.widgets : []) as { id: string; title?: unknown; type: string; params?: unknown }[];
      const byId = new Map(widgets.map((w) => [w.id, w]));
      const runs = await ctx.dashboards.results(ctx.t.orgId, ctx.t.projectId, a.dashboardId);
      return {
        id: d.id, name: text(d.name),
        widgets: runs.map((r) => {
          const w = byId.get(r.id);
          const base = { id: r.id, title: text(w?.title), type: r.type };
          return 'error' in r ? { ...base, error: text(r.error) } : { ...base, result: shapeWidgetResult(r.type, w?.params, r.result) };
        }),
      };
    },
  },
  {
    name: 'list_heatmap_pages', write: false, resource: 'analytics', optIn: true,
    description: 'Pages that have heatmap data in the period (default last 30 days) with their click count and the number of page views that recorded a scroll, busiest first. Paths are masked: only common route words are kept (/products/:param).',
    input: period,
    run: async (ctx, a) => maskHeatmapPages(await ctx.heatmaps.pages(ctx.t.orgId, ctx.t.projectId, { dateFrom: a.dateFrom, dateTo: a.dateTo })),
  },
  {
    name: 'get_heatmap', write: false, resource: 'analytics', optIn: true,
    description: `Click heatmap and scroll depth of a page (default last 30 days): total clicks, clicks per device, the busiest click bins on a normalized grid ({ x, y, count }, at most ${HEATMAP_BINS_MAX}, default ${HEATMAP_BINS_DEFAULT}) and the share of page views that scrolled to each depth. page is a pattern made of whole route segments: a route word (/pricing, /checkout...), :param or * for any one segment, ** for any number, e.g. /products/*. A segment that is a name or an id is refused (the counts would reveal what the answers mask). Counts only, no element, text or visitor.`,
    input: { page: z.string().min(1).max(300), device: DEVICES.optional(), maxBins: z.number().int().min(1).max(HEATMAP_BINS_MAX).optional(), ...period },
    run: async (ctx, a) => {
      const page = pathPattern(a.page, 'page');
      if (!page) throw new BadRequestException('page is required');
      const q = { dateFrom: a.dateFrom, dateTo: a.dateTo, device: a.device };
      const [clicks, scroll] = await Promise.all([ctx.heatmaps.clicks(ctx.t.orgId, ctx.t.projectId, page, q), ctx.heatmaps.scroll(ctx.t.orgId, ctx.t.projectId, page, q)]);
      const cap = Math.min(a.maxBins ?? HEATMAP_BINS_DEFAULT, HEATMAP_BINS_MAX);
      return {
        page, device: clicks.device, grid: clicks.grid, totalClicks: clicks.total, devices: clicks.devices,
        bins: clicks.points.slice(0, cap), binsTruncated: clicks.points.length > cap,
        scroll: { pageViews: scroll.total, depth: scroll.depth },
      };
    },
  },
];
