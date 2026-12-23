import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { defer, firstValueFrom } from 'rxjs';
import { apiUrl, seg } from './api';
import { rangeBounds } from './api-observe';
import { cohortFilter, Filters, dayEnd, dayStart, orderedDates } from './filters';

// ---------- query model (mirrors apps/server/src/analytics/dto.ts) ----------
export const PROP_OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'in', 'set', 'not_set'] as const;
export type PropOp = (typeof PROP_OPS)[number];
export interface PropFilter { key: string; op: PropOp; value?: unknown }
export interface QueryFilters {
  lastDays?: number; lastHours?: number; dateFrom?: string; dateTo?: string; environment?: string; appVersion?: string;
  properties?: PropFilter[]; cohortIds?: string[]; excludeCohortIds?: string[];
}
export interface Breakdown { property: string; limit?: number }
export interface FunnelStepDef { event: string; properties?: PropFilter[]; optional?: boolean }
export interface FunnelQuery {
  steps: FunnelStepDef[]; windowSeconds?: number; order?: 'strict' | 'loose'; breakdown?: Breakdown; compare?: boolean; filters?: QueryFilters;
}
export const MATHS = ['total', 'unique', 'sum', 'avg', 'min', 'max', 'p50', 'p90', 'p99'] as const;
export type Math_ = (typeof MATHS)[number];
export interface SeriesDef { id: string; event: string; math?: Math_; property?: string; properties?: PropFilter[]; label?: string }
export type Interval = 'hour' | 'day' | 'week';
export interface TrendsQuery { interval: Interval; series: SeriesDef[]; breakdown?: Breakdown; compare?: boolean; formula?: string; /** how a dashboard draws the widget (line when absent) */ chart?: 'line' | 'area' | 'bar'; filters?: QueryFilters }
export interface RetentionQuery { startEvent: string; returnEvent: string; startProperties?: PropFilter[]; period: 'day' | 'week'; periods?: number; filters?: QueryFilters }
export interface PathsQuery { startPath?: string; endPath?: string; steps?: number; limit?: number; groupPatterns?: string[]; events?: string[]; filters?: QueryFilters }

// ---------- revenue ----------
/** Project setting: which event is a purchase, where its amount is, and its currency (one code, or the property that holds it). */
export interface RevenueSetting { event: string; amountProperty: string; currency?: string; currencyProperty?: string }
/** `currency` null: amounts sent without a readable currency. */
export interface Money { currency: string | null; amount: number }
/** One amount per currency, refunds deducted. */
export interface Revenue { buyers: number; purchases: number; amounts: Money[] }
export interface RankedRevenue extends Revenue { value: string }
export interface RevenueResult extends Revenue { configured: boolean; sources: RankedRevenue[]; campaigns: RankedRevenue[] }
export interface RevenuePreview extends Revenue { events: number; refunds: number; ignored: number }
export interface RevenueSuggestions { events: { name: string; count: number }[]; amounts: { key: string; count: number; likely: boolean }[]; currencies: { key: string; codes: string[] }[] }

// ---------- results ----------
export interface FunnelStep { index: number; event: string; optional: boolean; count: number; reached: number; conversionFromPrevious: number | null; conversionFromFirst: number; dropOff: number; medianSecondsFromFirst: number | null }
export interface FunnelGroup { breakdown?: string; steps: FunnelStep[]; conversionRate: number; medianConversionSeconds: number | null; /** Purchases of the people who reached the last step; absent when revenue is not set up. */ revenue?: Revenue }
export interface FunnelResult { order: 'strict' | 'loose'; windowSeconds: number; groups: FunnelGroup[]; previous?: { groups: FunnelGroup[] } }
export interface DroppedUser { distinctId: string; sessionId: string | null; lastEventAt: string }
/** What the people who dropped at a step met in the session where they stopped; every figure counts people among `examined`. */
export interface DropErrors {
  total: number; examined: number; withoutSession: number; affected: number; errors: number; failedRequests: number; rageClicks: number;
  topErrors: { issueId: string | null; title: string; users: number }[]; topRequests: { method: string; host: string | null; path: string; status: number; users: number }[];
}
export interface DroppedResult { total: number; users: DroppedUser[] }
export interface TrendSeries { id: string; label: string; breakdown?: string; /** null: an empty bucket (an average of nothing) */ data: (number | null)[]; total: number | null }
export interface TrendsResult { interval: Interval; buckets: string[]; series: TrendSeries[]; formula?: TrendSeries; previous?: { buckets: string[]; series: TrendSeries[]; formula?: TrendSeries } }
export interface RetentionCohort { date: string; size: number; retained: (number | null)[]; rates: (number | null)[] }
export interface RetentionResult { period: 'day' | 'week'; periods: number; cohorts: RetentionCohort[] }
export interface PathNode { id: string; step: number; path: string; sessions: number }
export interface PathLink { source: string; target: string; value: number }
export interface PathsResult { sessions: number; entries: { path: string; sessions: number }[]; exits: { path: string; sessions: number }[]; nodes: PathNode[]; links: PathLink[] }
export interface LifecycleResult { interval: string; buckets: string[]; new: number[]; returning: number[]; resurrecting: number[]; dormant: number[] }
export interface StickinessResult { interval: string; periodLength: number; totalUsers: number; buckets: { active: number; users: number; share: number }[] }
export interface CorrelationItem { kind: 'property' | 'event'; key: string; value?: string; successWith: number; successWithout: number; failureWith: number; failureWithout: number; oddsRatio: number | null; correlation: 'success' | 'failure' }
/** `propertiesWithheld`: the member's custom role hides personal data, so only event items came back. */
export interface CorrelationResult { successUsers: number; failureUsers: number; items: CorrelationItem[]; propertiesWithheld?: boolean }
export interface AttributionResult { conversions: number; rows: { label: string; firstTouch: number; lastTouch: number; /** Absent when revenue is not set up. */ revenue?: { first: Revenue; last: Revenue } }[] }

export interface Cohort { id: string; name: string; kind: 'dynamic' | 'static'; definition: CohortDefinition | null; lastComputedAt: string | null; createdAt: string; memberCount?: number }
export interface CohortRule { type: 'person' | 'event'; key?: string; op?: PropOp | 'gt' | 'gte' | 'eq' | 'lte' | 'lt'; value?: unknown; event?: string; countOp?: 'gte' | 'gt' | 'eq' | 'lte' | 'lt'; count?: number; days?: number; properties?: PropFilter[] }
export interface CohortDefinition { match: 'all' | 'any'; rules: CohortRule[] }
export interface Widget { id?: string; title: string; type: WidgetType; params: Record<string, unknown>; layout?: { w?: number } }
export type WidgetType = 'trends' | 'funnel' | 'retention' | 'paths' | 'lifecycle' | 'stickiness' | 'correlation' | 'attribution' | 'web';
export interface Dashboard { id: string; name: string; widgets: Widget[]; updatedAt: string }
/** `denied`: what the member's custom role refuses in this widget (a breakdown or property filters without view_personal_data); not run. */
export interface WidgetResult { id: string; type: WidgetType; result?: unknown; error?: string; denied?: 'breakdown' | 'property_filter' | 'cohort' }
/** A dashboard sent by e-mail (`scheduled_reports` module). Weekday 1 = Monday ... 7 = Sunday; monthly reports go out on the 1st. */
export type ReportFrequency = 'weekly' | 'monthly';
export interface ReportRecipient { userId: string; email: string; name: string | null; unsubscribed: boolean }
/** Someone outside the organization (administrators only): masked address for everyone else. `resendAt`: when the confirmation e-mail can go again. */
export type ExternalRecipientState = 'pending' | 'expired' | 'confirmed' | 'unsubscribed';
export interface ExternalRecipient { id: string; email: string; state: ExternalRecipientState; invitedAt: string; confirmedAt: string | null; resendAt: string | null }
export interface ReportSchedule {
  id: string; dashboardId: string; frequency: ReportFrequency; weekday: number | null; hour: number; timeZone: string; enabled: boolean;
  nextRunAt: string; lastAttemptAt: string | null; lastSentAt: string | null; lastError: string | null; createdAt: string; recipients: ReportRecipient[];
  /** Absent from older servers. */
  externalRecipients?: ExternalRecipient[];
}
export interface ReportCandidate { userId: string; email: string; name: string | null }
export interface ReportScheduleInput { frequency: ReportFrequency; weekday?: number; hour: number; timeZone: string; recipients: string[]; externalRecipients?: string[] }
export interface Annotation { id: string; ts: string; text: string }
export interface HeatmapPage { urlPattern: string; clicks: number; pageViewsWithScroll: number }
/** Layout a heatmap is drawn for: mobile = viewport under 768 px or a native app. */
export type HeatmapDevice = 'desktop' | 'mobile';
export interface HeatmapClicks { urlPattern: string; device: HeatmapDevice | null; grid: number; total: number; /** clicks per device in the period, whichever one is asked */ devices: Record<HeatmapDevice, number>; points: { x: number; y: number; count: number }[] }
export interface HeatmapScroll { urlPattern: string; device: HeatmapDevice | null; total: number; depth: { pct: number; reached: number; share: number }[] }
export interface Frustration { path: string; rageClicks: number; deadClicks: number; errorClicks: number; sessions: number; selectors: { selector: string; rageClicks: number; deadClicks: number; errorClicks: number }[] }
/** Replay background of a heatmap: chunks 0..showSeq to load, paused at showAt; seq = chunk holding the FullSnapshot; href = recorded URL. */
export interface HeatmapSnapshot { sessionId: string; seq: number; showSeq: number; showAt: string; url: string; href: string; pageViewAt: string }

/** Global filters -> server FiltersDto. `tz` is the project's time zone: custom days are its days. */
export function toQueryFilters(f: Pick<Filters, 'range' | 'from' | 'to' | 'env' | 'version' | 'cohort' | 'notCohort'>, tz?: string): QueryFilters {
  const out: QueryFilters = {};
  const [from, to] = orderedDates(f.from, f.to);
  const start = f.range === 'custom' ? dayStart(from, tz) : null;
  if (start) {
    out.dateFrom = start.toISOString(); // whole days, like the bounds the other views show
    const end = dayEnd(to, tz);
    if (end) out.dateTo = end.toISOString(); // dateTo is exclusive
  } else if (f.range === '1h') out.lastHours = 1; // relative on the server, so a saved widget stays "the last hour" instead of freezing the bounds
  else out.lastDays = ({ '24h': 1, '7d': 7, '30d': 30, '90d': 90 } as Record<string, number>)[f.range] ?? 7;
  if (f.env) out.environment = f.env;
  if (f.version) out.appVersion = f.version;
  return Object.assign(out, cohortFilter(f));
}

@Injectable({ providedIn: 'root' })
export class AnalyticsApi {
  private readonly http = inject(HttpClient);
  private readonly names = new Map<string, Promise<string[]>>();
  private p = (project: string, path: string) => apiUrl(`/projects/${seg(project)}${path}`);

  run<T>(project: string, type: string, body: object) { return this.http.post<T>(this.p(project, `/analytics/${seg(type)}`), body); }
  dropErrors(project: string, body: object) { return this.http.post<DropErrors>(this.p(project, '/analytics/funnel/dropped/errors'), body); }
  dropped(project: string, body: object) { return this.http.post<DroppedResult>(this.p(project, '/analytics/funnel/dropped'), body); }
  revenuePreview(project: string, body: RevenueSetting) { return this.http.post<RevenuePreview>(this.p(project, '/analytics/revenue/preview'), body); }
  revenueSuggestions(project: string, event?: string) { return this.http.get<RevenueSuggestions>(this.p(project, '/analytics/revenue/suggestions'), { params: event ? { event } : {} }); }
  /** Event names for autocompletion, cached per project. A failure gives no suggestions this time but is not cached: the next call asks again. */
  eventNames(project: string): Promise<string[]> {
    const hit = this.names.get(project);
    if (hit) return hit;
    const r: Promise<string[]> = firstValueFrom(defer(() => this.http.get<unknown>(this.p(project, '/events/names')))).then(
      (x) => (Array.isArray(x) ? x.flatMap((n) => (typeof n === 'string' ? [n] : typeof (n as { name?: unknown } | null)?.name === 'string' ? [(n as { name: string }).name] : [])) : []),
      () => { if (this.names.get(project) === r) this.names.delete(project); return []; },
    );
    this.names.set(project, r);
    return r;
  }

  cohorts(p: string) { return this.http.get<Cohort[]>(this.p(p, '/cohorts')); }
  cohort(p: string, id: string) { return this.http.get<Cohort>(this.p(p, `/cohorts/${seg(id)}`)); }
  createCohort(p: string, b: { name: string; kind: 'dynamic' | 'static'; definition?: CohortDefinition; distinctIds?: string[] }) { return this.http.post<Cohort>(this.p(p, '/cohorts'), b); }
  updateCohort(p: string, id: string, b: { name?: string; definition?: CohortDefinition }) { return this.http.patch<Cohort>(this.p(p, `/cohorts/${seg(id)}`), b); }
  deleteCohort(p: string, id: string) { return this.http.delete<void>(this.p(p, `/cohorts/${seg(id)}`)); }
  recompute(p: string, id: string) { return this.http.post<Cohort>(this.p(p, `/cohorts/${seg(id)}/recompute`), {}); }
  members(p: string, id: string, limit: number, offset: number) { return this.http.get<{ total: number; members: string[] }>(this.p(p, `/cohorts/${seg(id)}/members`), { params: { limit, offset } }); }
  setMembers(p: string, id: string, b: { csv?: string; distinctIds?: string[] }) { return this.http.put<Cohort>(this.p(p, `/cohorts/${seg(id)}/members`), b); }
  membersCsvUrl(p: string, id: string) { return this.p(p, `/cohorts/${seg(id)}/members.csv`); }

  dashboards(p: string) { return this.http.get<Dashboard[]>(this.p(p, '/dashboards')); }
  dashboard(p: string, id: string) { return this.http.get<Dashboard>(this.p(p, `/dashboards/${seg(id)}`)); }
  createDashboard(p: string, b: { name: string; widgets?: Widget[] }) { return this.http.post<Dashboard>(this.p(p, '/dashboards'), b); }
  /** `updatedAt`: the version the list was edited from; the server answers 409 when the dashboard changed since. */
  updateDashboard(p: string, id: string, b: { name?: string; widgets?: Widget[]; updatedAt?: string }) { return this.http.patch<Dashboard>(this.p(p, `/dashboards/${seg(id)}`), b); }
  deleteDashboard(p: string, id: string) { return this.http.delete<void>(this.p(p, `/dashboards/${seg(id)}`)); }
  dashboardResults(p: string, id: string) { return this.http.get<WidgetResult[]>(this.p(p, `/dashboards/${seg(id)}/results`)); }
  private reports(p: string, id: string, rest = '') { return this.p(p, `/dashboards/${seg(id)}/report-schedules${rest}`); }
  reportSchedules(p: string, id: string) { return this.http.get<ReportSchedule[]>(this.reports(p, id)); }
  reportCandidates(p: string, id: string) { return this.http.get<ReportCandidate[]>(this.reports(p, id, '/candidates')); }
  createReportSchedule(p: string, id: string, b: ReportScheduleInput) { return this.http.post<ReportSchedule>(this.reports(p, id), b); }
  updateReportSchedule(p: string, id: string, sid: string, b: Partial<ReportScheduleInput> & { enabled?: boolean }) { return this.http.patch<ReportSchedule>(this.reports(p, id, `/${seg(sid)}`), b); }
  deleteReportSchedule(p: string, id: string, sid: string) { return this.http.delete<void>(this.reports(p, id, `/${seg(sid)}`)); }
  /** Sends the confirmation e-mail of an outside address again (administrators, once an hour at most). */
  resendReportInvite(p: string, id: string, sid: string, rid: string) { return this.http.post<ReportSchedule>(this.reports(p, id, `/${seg(sid)}/external-recipients/${seg(rid)}/resend`), {}); }
  removeReportExternal(p: string, id: string, sid: string, rid: string) { return this.http.delete<void>(this.reports(p, id, `/${seg(sid)}/external-recipients/${seg(rid)}`)); }
  /** Sends the report to the signed-in person only, marked as a test. */
  testReport(p: string, id: string, b: { frequency?: ReportFrequency; timeZone?: string }) { return this.http.post<{ sent: boolean }>(this.reports(p, id, '/test'), b); }
  annotations(p: string, dateFrom?: string, dateTo?: string) { return this.http.get<Annotation[]>(this.p(p, '/annotations'), { params: { ...(dateFrom ? { dateFrom } : {}), ...(dateTo ? { dateTo } : {}) } }); }
  addAnnotation(p: string, b: { ts: string; text: string }) { return this.http.post<Annotation>(this.p(p, '/annotations'), b); }
  deleteAnnotation(p: string, id: string) { return this.http.delete<void>(this.p(p, `/annotations/${seg(id)}`)); }

  heatPages(p: string, r: { dateFrom?: string; dateTo?: string }) { return this.http.get<HeatmapPage[]>(this.p(p, '/heatmaps/pages'), { params: { ...r } }); }
  heatClicks(p: string, urlPattern: string, device: HeatmapDevice, r: { dateFrom?: string; dateTo?: string }) { return this.http.get<HeatmapClicks>(this.p(p, '/heatmaps/clicks'), { params: { urlPattern, device, ...r } }); }
  heatScroll(p: string, urlPattern: string, device: HeatmapDevice, r: { dateFrom?: string; dateTo?: string }) { return this.http.get<HeatmapScroll>(this.p(p, '/heatmaps/scroll'), { params: { urlPattern, device, ...r } }); }
  heatFrustration(p: string, r: { dateFrom?: string; dateTo?: string }) { return this.http.get<Frustration[]>(this.p(p, '/heatmaps/frustration'), { params: { ...r } }); }
  heatSnapshot(p: string, urlPattern: string, device: HeatmapDevice) { return this.http.get<HeatmapSnapshot>(this.p(p, '/heatmaps/snapshot'), { params: { urlPattern, device } }); }
  replayChunks(p: string, sessionId: string) { return this.http.get<{ seq: number; kind: string; firstTs: string; lastTs: string }[]>(this.p(p, `/sessions/${seg(sessionId)}/replay`)); }
  replayChunk(p: string, sessionId: string, seq: number) { return this.http.get<unknown>(this.p(p, `/sessions/${seg(sessionId)}/replay/${seq}`)); }
}

/** Absolute bounds for the endpoints that take dateFrom/dateTo only (heatmaps). */
export function rangeDates(f: Pick<Filters, 'range' | 'from' | 'to'>, now = new Date(), tz?: string): { dateFrom: string; dateTo?: string } {
  const q = toQueryFilters({ ...f, env: null, version: null }, tz);
  return { dateFrom: q.dateFrom ?? rangeBounds(f, now, tz).from.toISOString(), ...(q.dateTo ? { dateTo: q.dateTo } : {}) };
}
