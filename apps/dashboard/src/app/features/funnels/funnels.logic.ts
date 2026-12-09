import { FunnelGroup, FunnelQuery, PropFilter, QueryFilters } from '../../core/api-analytics';
import { cleanFilters, isRecord, oneOf, sanitizeFilters, text } from '../analytics-shared/analysis';

export type WindowUnit = 'minute' | 'hour' | 'day';
export interface StepDraft { event: string; optional?: boolean; properties?: PropFilter[] }
export interface FunnelDraft { steps: StepDraft[]; windowValue: number; windowUnit: WindowUnit; order: 'strict' | 'loose'; breakdown: string; compare: boolean }

export const UNIT_SECONDS: Record<WindowUnit, number> = { minute: 60, hour: 3600, day: 86400 };
/** A draft read from a link, a widget or localStorage may hold anything: keep the usable steps (at most 10) and known values, else the defaults. */
export function normalizeDraft(d: FunnelDraft): FunnelDraft {
  const steps = (Array.isArray(d.steps) ? d.steps : []).filter(isRecord).slice(0, 10).map((s): StepDraft => ({
    event: text(s['event']),
    ...(s['optional'] === true ? { optional: true } : {}),
    ...(Array.isArray(s['properties']) ? { properties: sanitizeFilters(s['properties']) } : {}),
  }));
  return { ...d, steps: steps.length ? steps : DEFAULT_DRAFT.steps, windowUnit: oneOf(d.windowUnit, ['minute', 'hour', 'day'], 'day'), order: oneOf(d.order, ['strict', 'loose'], 'strict') };
}

export const DEFAULT_DRAFT: FunnelDraft = { steps: [{ event: '$pageview' }, { event: '' }], windowValue: 14, windowUnit: 'day', order: 'strict', breakdown: '', compare: false };
const MAX_WINDOW = 90 * 86400;

/** A page-view step is narrowed by URL with its first `url contains` filter, edited right in the step row. */
const isUrl = (f: PropFilter) => f.key === 'url' && f.op === 'contains';
export const stepUrl = (s: StepDraft): string => String(s.properties?.find(isUrl)?.value ?? '');
export function withStepUrl(s: StepDraft, url: string): StepDraft {
  const rest = (s.properties ?? []).filter((f) => !isUrl(f)), v = url.trim();
  return { ...s, properties: v ? [{ key: 'url', op: 'contains', value: v }, ...rest] : rest };
}

/** `?q=` of a funnel from a page view (narrowed to `url` when given) to `event`; from a page view alone, step 2 is left to fill. */
export function funnelLink(event: string, url = ''): string {
  const first = withStepUrl({ event: '$pageview' }, url);
  return JSON.stringify({ steps: [first, { event: event === '$pageview' ? '' : event }] });
}

/** null while the draft is not runnable (fewer than 2 named steps), so the page shows the editor hint instead of an error. */
export function buildQuery(d: FunnelDraft, filters: QueryFilters): FunnelQuery | null {
  const steps = d.steps.filter((s) => s.event.trim());
  if (steps.length < 2 || steps.length > 10) return null;
  // A draft from a link or a widget may hold anything: NaN, a fraction, an unknown unit. The window is a whole number of seconds, 1 s to 90 days.
  const value = Number.isFinite(Number(d.windowValue)) ? Number(d.windowValue) : DEFAULT_DRAFT.windowValue;
  const windowSeconds = Math.min(MAX_WINDOW, Math.max(1, Math.round(value * (UNIT_SECONDS[d.windowUnit] ?? UNIT_SECONDS.day))));
  return {
    steps: steps.map((s, i) => ({ event: s.event.trim(), properties: cleanFilters(s.properties), ...(s.optional && i > 0 && i < steps.length - 1 ? { optional: true } : {}) })),
    windowSeconds, order: d.order, ...(d.breakdown.trim() ? { breakdown: { property: d.breakdown.trim(), limit: 5 } } : {}),
    ...(d.compare ? { compare: true } : {}), filters,
  };
}

/** Body of the dropped-users request: the funnel as run, narrowed to the breakdown group on screen so the list matches the bars (null while that group is not known yet). */
export function droppedBody(q: FunnelQuery, step: number, limit: number, group: FunnelGroup | null): (FunnelQuery & { step: number; limit: number; breakdownValue?: string }) | null {
  if (q.breakdown && group?.breakdown === undefined) return null;
  return { ...q, step, limit, ...(q.breakdown && group?.breakdown !== undefined ? { breakdownValue: group.breakdown } : {}) };
}

export interface BarRow { index: number; event: string; optional: boolean; count: number; width: number; prevWidth: number; dropped: number; fromPrev: number | null; fromFirst: number; median: number | null; ghost: number | null; selectable: boolean }

/**
 * Bar geometry (shares of the first step) for one group; `previous` adds the ghost marker of the compared period.
 * An optional step has two figures: `count` (users who did it, the bar) and `reached` (those who did it or skipped it, who go on to the next
 * step). Drop-offs and the hatched "lost" area are measured on `reached`, so skipping an optional step is never counted as a loss, and users
 * who skipped it are not counted as lost at the step after it. Nobody drops at an optional step: it cannot be drilled into.
 */
export function barRows(g: FunnelGroup, previous?: FunnelGroup): BarRow[] {
  const first = g.steps[0]?.count || 1, pfirst = previous?.steps[0]?.count || 0;
  const through = (s: FunnelGroup['steps'][number]) => s.reached ?? s.count;
  return g.steps.map((s, i) => {
    const prev = i ? g.steps[i - 1] : null;
    return {
      index: s.index, event: s.event, optional: s.optional, count: s.count, width: s.count / first,
      prevWidth: prev ? through(prev) / first : 1,
      dropped: prev && !s.optional ? Math.max(0, through(prev) - through(s)) : 0,
      fromPrev: s.optional ? null : s.conversionFromPrevious,
      fromFirst: s.optional ? s.count / first : s.conversionFromFirst,
      median: s.medianSecondsFromFirst,
      ghost: previous?.steps[i] && pfirst ? previous.steps[i].count / pfirst : null,
      selectable: i > 0 && !s.optional,
    };
  });
}
