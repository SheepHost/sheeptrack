/**
 * Response bodies of the public operations, written once here and attached by buildPublicSpec (openapi/public-spec.ts).
 * The e2e test openapi-responses.e2e.ts reads real answers of a seeded project and checks them against these schemas
 * (types, required fields and undeclared fields), so a handler that changes its answer breaks that test until this file follows.
 * Free-form JSON stored as is (filters, widget parameters, event properties) stays an open object. Dates are ISO 8601 strings.
 * Clients must ignore fields they do not know: new response fields are not a breaking change (see docs/api.md).
 */
import { REPLAY_REASONS } from '@sheeptrack/protocol';
import { CAPABILITIES } from '../auth/capabilities.js';

type S = Record<string, unknown>;

const str: S = { type: 'string' };
const dt: S = { type: 'string', format: 'date-time' };
const int: S = { type: 'integer' };
const num: S = { type: 'number' };
const bool: S = { type: 'boolean' };
/** Open JSON object: stored as the caller sent it. */
const free: S = { type: 'object', additionalProperties: true };
const nul = (s: S): S => ({ ...s, nullable: true });
const arr = (items: S): S => ({ type: 'array', items });
const en = (...values: string[]): S => ({ type: 'string', enum: values });
const ref = (name: string): S => ({ $ref: `#/components/schemas/${name}` });
const nref = (name: string): S => ({ nullable: true, allOf: [ref(name)] });
/** Object with every property required except the names in \`optional\`. */
const obj = (properties: Record<string, S>, optional: string[] = []): S => ({
  type: 'object', properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});
const page = (item: string, key = 'items'): S => obj({ [key]: arr(ref(item)), nextCursor: nul(str) });

const roleEnum = en('viewer', 'member', 'admin', 'owner');

const projectProps: Record<string, S> = {
  id: str, organizationId: str, name: str,
  publicKey: { ...str, description: 'Write-only ingestion key (pk_…)' },
  previousPublicKey: nul(str), previousKeyExpiresAt: nul(dt),
  allowedOrigins: arr(str), allowedAppIds: arr(str), timezone: str, environmentDefault: str,
  eventSampleRate: num, sessionSampleRate: num, replaySampleRate: num,
  retentionEventsDays: int, retentionReplayDays: int, retentionReplayExtendedDays: nul(int), retentionReplayExtendedLostAt: nul(dt), replayQuotaMonth: nul(int),
  settings: free, revenue: { ...nref('RevenueSetting'), description: 'Purchase event, amount and currency of the revenue figures; null when not set up' }, mcpEnabled: bool, mcpTools: arr(str), mcpWrite: bool,
  githubRepo: nul(str), githubRepoId: nul(int), githubHtmlUrl: nul(str), githubSourceRoot: str, githubTagPrefix: str,
  githubAutoIssues: bool, githubAutoThreshold: int, githubAutoSince: nul(dt), createdAt: dt,
};

const flagProps: Record<string, S> = {
  id: str, projectId: str, organizationId: str, key: str, environment: en('prod', 'dev'), name: str, description: str, active: bool,
  filters: { type: 'array', items: free, description: 'Condition groups, as sent when the flag was written' },
  rolloutPercent: num, variants: nul(arr(free)), payloads: nul(free), serverOnly: bool,
  scheduleOn: nul(dt), scheduleOff: nul(dt), dependsOn: nul(str), version: int, updatedBy: nul(str), updatedAt: dt,
};

const cohortProps: Record<string, S> = {
  id: str, projectId: str, organizationId: str, name: str, kind: en('dynamic', 'static'),
  definition: free, lastComputedAt: nul(dt), createdAt: dt, memberCount: int,
};

const experimentProps: Record<string, S> = {
  id: str, projectId: str, organizationId: str, flagId: nul(str), name: str, goal: free,
  status: en('draft', 'running', 'stopped'), startedAt: nul(dt), endedAt: nul(dt), results: nul(free), createdAt: dt,
};

const issueProps: Record<string, S> = {
  id: str, projectId: str, organizationId: str, fingerprint: str, title: str, status: en('open', 'resolved', 'ignored', 'regressed'),
  firstSeen: dt, lastSeen: dt, count: int, lastVersion: nul(str), versions: arr(str), resolvedVersion: nul(str),
  githubIssueNumber: nul(int), githubIssueUrl: nul(str), githubState: nul(str), githubClaimedAt: nul(dt),
};

const sessionProps: Record<string, S> = {
  id: str, distinctId: nul(str), environment: str, startedAt: dt, endedAt: dt, durationMs: int, entryUrl: nul(str),
  platform: nul(str), os: nul(str), appVersion: nul(str), country: nul(str), errorCount: int, hasReplay: bool, bytes: int,
  rageClicks: int, deadClicks: int, errorClicks: int, frustrationScore: int,
  viewed: { ...bool, description: 'Seen by the signed-in user; absent for API keys' },
  live: { ...bool, description: 'The visit is happening now: its recording was still arriving in the last two minutes' },
};

const shareLinkProps: Record<string, S> = {
  id: str, targetKind: en('replay', 'project'), targetId: nul(str), createdAt: dt, expiresAt: nul(dt), revokedAt: nul(dt),
  status: en('active', 'expired', 'revoked'),
  hasPassword: { ...bool, description: 'The link asks for a password before showing anything (the password itself is never returned)' },
};

const comparison = obj({
  rateControl: num, rateTest: num, diff: num, relativeLift: nul(num), z: num, pValue: num,
  ci: arr(num), relativeCi: nul(arr(num)), reliable: bool, significant: bool,
});
const sampleRatio = obj({
  expected: { ...free, description: 'Share (0..1) of the exposures each variant should get, by variant key' },
  chi2: num, df: int, pValue: num, mismatch: bool,
});
const bayes = obj({ probBest: num, probBeatControl: nul(num), expectedLoss: num, credible95: arr(num), mean: num });

const series = obj({ id: str, label: str, breakdown: str, data: arr(nul(num)), total: nul(num) }, ['breakdown']);
const ranked = obj({ value: str, pageviews: int, visitors: int });
const funnelStep = obj({
  index: int, event: str, optional: bool, count: int, reached: int,
  conversionFromPrevious: nul(num), conversionFromFirst: nul(num), dropOff: int, medianSecondsFromFirst: nul(num),
});
const funnelGroup = obj({ breakdown: str, steps: arr(funnelStep), conversionRate: nul(num), medianConversionSeconds: nul(num), revenue: { ...ref('Revenue') } }, ['breakdown', 'revenue']);
const revenueProps: Record<string, S> = {
  buyers: { ...int, description: 'People with at least one purchase' }, purchases: int,
  amounts: { ...arr(obj({ currency: { ...nul(str), description: 'ISO 4217 code; null when the event does not name one' }, amount: num })), description: 'One total per currency, refunds deducted' },
};
const frustrationCounts = { rageClicks: int, deadClicks: int, errorClicks: int };

/** Named schemas added to the document (only those an operation uses are kept). */
export const RESPONSE_COMPONENTS: Record<string, S> = {
  Project: obj(projectProps),
  ProjectListItem: obj({
    ...projectProps,
    role: { ...roleEnum, description: 'Role of the caller on this project' },
    restriction: { ...nref('RoleRestriction'), description: 'Custom role that limits the caller (or the member who created the key) on this project; null when none' },
  }),
  RoleRestriction: obj({
    id: str, name: str, baseRole: en('viewer', 'member', 'admin'),
    removed: arr(en(...CAPABILITIES)), capabilities: arr(en(...CAPABILITIES)),
    inactive: { ...bool, description: 'True when the server cannot apply the custom role (commercial edition absent): the strict fallback applies' },
  }),
  ProjectSnippet: obj({
    publicKey: str, host: { ...str, description: 'Where the SDK sends: the project\'s active custom tracking domain, else the instance' },
    instanceHost: { ...str, description: 'The instance address (dashboard, API, llms.txt)' }, script: str, npm: str,
  }),

  FeatureFlagRow: obj(flagProps),
  Flag: obj({ ...flagProps, effectiveActive: { ...bool, description: 'Value actually served once the dependency flag is applied' } }),
  FlagSnapshot: obj({
    name: str, description: str, active: bool, filters: arr(free), rolloutPercent: num, variants: nul(arr(free)), payloads: nul(free),
    serverOnly: bool, scheduleOn: nul(str), scheduleOff: nul(str), dependsOn: nul(str),
  }, ['name', 'description', 'active', 'filters', 'rolloutPercent', 'variants', 'payloads', 'serverOnly', 'scheduleOn', 'scheduleOff', 'dependsOn']),
  FlagHistoryEntry: obj({ id: str, flagId: str, organizationId: str, version: int, changedBy: nul(str), changedAt: dt, before: nref('FlagSnapshot'), after: nref('FlagSnapshot') }),
  FlagEvaluation: obj({ enabled: bool, variant: str, payload: {} }, ['variant', 'payload']),

  Cohort: obj(cohortProps),
  CohortMembers: obj({ total: int, members: arr(str) }),

  Dashboard: obj({ id: str, projectId: str, organizationId: str, name: str, widgets: arr(free), createdBy: nul(str), createdAt: dt, updatedAt: dt }),
  DashboardWidgetResult: obj({ id: str, type: str, result: { description: 'Result of the widget query; same shape as the matching analytics operation' }, error: str }, ['result', 'error']),
  Annotation: obj({ id: str, projectId: str, organizationId: str, ts: dt, text: str, createdBy: nul(str), createdAt: dt, source: nul(str), externalId: nul(str) }),

  Experiment: obj(experimentProps),
  ExperimentListItem: obj({ ...experimentProps, flag: nul(obj({ id: str, key: str, environment: str })) }),
  ExperimentDetail: obj({ ...experimentProps, flag: nref('FeatureFlagRow') }),
  VariantResult: obj({ variant: str, exposed: int, converted: int, rate: num, frequentist: nul(comparison), bayesian: bayes }),
  ExperimentEstimate: obj({
    measured: { ...nul(num), description: 'Share of the people seen over the last 30 days who did the goal; null when nobody did' }, baseline: nul(num), people: int,
    days: { ...int, description: 'Days of history measured, 30 at most' }, share: { ...num, description: 'Share of visitors the flag lets in' }, targeted: bool,
    perVariant: nul(int), daysNeeded: nul(int), perDay: num,
    problem: nul({ ...str, enum: ['no_split', 'zero_rollout', 'no_history', 'too_high', 'no_traffic'] }),
  }),
  ExperimentAnalysis: obj({
    control: str, alpha: num, alphaPerComparison: num, variants: arr(ref('VariantResult')),
    chiSquare: obj({ chi2: nul(num), df: int, pValue: nul(num) }),
    minSampleSizePerVariant: nul(num), mde: num, sampleSizeReached: bool, significant: bool, reliable: bool, leader: nul(str),
    sampleRatio: nul(sampleRatio),
  }),
  RevenueVariantResult: obj({
    variant: str, exposed: int, buyers: int, revenue: num, perUser: num, stdDev: num,
    comparison: nul(obj({ diff: num, relativeLift: nul(num), t: num, df: num, pValue: num, ci: arr(num), relativeCi: nul(arr(num)), reliable: bool, significant: bool })),
  }),
  RevenueAnalysis: obj({
    currency: str, control: str, alpha: num, alphaPerComparison: num, variants: arr(ref('RevenueVariantResult')), mde: num,
    minSampleSizePerVariant: nul(num), sampleSizeReached: bool, minBuyersPerVariant: int, significant: bool, reliable: bool, leader: nul(str),
    sampleRatio: nul(sampleRatio),
    otherCurrencies: { ...arr(obj({ currency: nul(str), purchases: int })), description: 'Purchases left out because they are in another currency' },
  }),
  ExperimentResults: obj({
    status: str, frozen: { ...bool, description: 'True once the experiment is stopped: the results no longer change' },
    flagKey: str, from: dt, to: dt, computedAt: dt, analysis: { ...nref('ExperimentAnalysis'), description: 'Null for a revenue goal (see revenue)' }, revenue: { ...nref('RevenueAnalysis'), description: 'Results of a revenue goal: Welch t-test on the revenue per exposed person' }, note: str, winner: nul(str), shipped: bool,
  }, ['flagKey', 'from', 'to', 'computedAt', 'analysis', 'revenue', 'note', 'winner', 'shipped']),

  Issue: obj(issueProps),
  IssuePlace: obj({ path: { ...str, description: 'Path of the page (no query string) or name of the app screen' }, people: int, occurrences: int }),
  IssueSeen: obj({
    kind: { ...str, enum: ['blocked', 'request', 'repeated', 'click'] }, button: { ...bool, description: 'The element clicked is a button' },
    status: { ...int, description: 'kind=request: HTTP status of the failed request' }, path: str, afterClick: bool,
  }, ['button', 'status', 'path', 'afterClick']),
  IssueListItem: obj({ ...issueProps, replay: nul(obj({ sessionId: str, ts: dt })), people: { ...int, description: 'People affected over the period' }, pages: arr(ref('IssuePlace')), pageCount: int, seen: nref('IssueSeen') }),
  IssuePage: page('IssueListItem'),
  IssueOccurrence: obj({ id: str, ts: dt, distinctId: nul(str), sessionId: nul(str), release: nul(str), message: nul(str), stack: nul(str), stackResolved: nul(str), url: nul(str) }),
  IssueSession: obj({
    id: str, distinctId: nul(str), startedAt: dt, durationMs: int, errorCount: int, hasReplay: bool, platform: nul(str), appVersion: nul(str), country: nul(str),
    errorAt: dt, occurrences: int,
  }),
  SuspectCommit: obj({ sha: str, authorLogin: nul(str), message: { ...str, description: 'First line of the commit message' }, committedAt: nul(dt), url: str }),
  SuspectResult: obj({
    commit: nref('SuspectCommit'),
    reason: nul(en('not_linked', 'no_release', 'no_frame', 'not_found', 'paused', 'unavailable')),
    frame: nul(obj({ path: str, line: int, ref: str })),
  }),
  IssueDetail: obj({ issue: ref('Issue'), occurrences: arr(ref('IssueOccurrence')), sessions: arr(ref('IssueSession')), impact: obj({ people: int, occurrences: int, pages: arr(ref('IssuePlace')), pageCount: int }), seen: nref('IssueSeen') }),

  Session: obj(sessionProps, ['viewed', 'live']),
  SessionPage: page('Session'),
  SessionEvent: obj({ id: str, ts: dt, name: str, distinctId: nul(str), props: nul(free) }),
  SessionDetail: obj({
    session: ref('Session'), events: arr(ref('SessionEvent')), truncated: bool, totalEvents: int,
    omitted: nul(obj({ count: int, afterIndex: int, from: dt, to: dt })),
    replay: ref('ReplayInfo'),
  }),
  ReplayInfo: obj({
    status: { ...en('available', 'partial', 'not_recorded', 'expired', 'unknown'), description: 'available: chunks cover the session; partial: chunks with a hole, a late start, an early end or a refused chunk; not_recorded: no chunk, known reason; expired: removed by retention; unknown: no chunk and no recorded reason (older session or SDK)' },
    reason: { ...nul(en(...REPLAY_REASONS)), description: 'The known cause, null when unknown' },
    possible: { ...arr(en(...REPLAY_REASONS)), description: "When reason is null and status is unknown: causes made likely by the project's current settings and usage, most likely first" },
  }),
  ReplayChunkInfo: obj({ seq: int, kind: en('dom', 'frames'), bytes: int, firstTs: dt, lastTs: dt, hasFullSnapshot: bool }),
  SessionComment: obj({ id: str, sessionId: str, offsetMs: int, text: str, createdAt: dt, author: nul(obj({ id: str, name: str })) }),
  SessionPlaylist: obj({
    id: str, name: str, kind: en('filters', 'collection'), filters: free, createdBy: nul(str), createdAt: dt, updatedAt: dt,
    sessionCount: nul(int), contains: { ...bool, description: 'Only when the list was asked for one session: is it in the collection' },
  }, ['contains']),

  ShareLink: obj({ ...shareLinkProps, mine: { ...bool, description: 'Created by the caller (always false for an API key); only these links can be revoked by a member' } }),
  ShareLinkCreated: obj({ ...shareLinkProps, token: { ...str, description: 'Returned once: only its hash is stored' }, url: str }),
  SourcemapRelease: obj({ release: str, files: arr(str), uploadedAt: dt }),
  SourcemapUpload: obj({ id: str, release: str, file: str, createdAt: dt }),

  Event: obj({ id: str, ts: dt, name: str, distinctId: str, personId: str, sessionId: nul(str), environment: str, props: free }),
  EventPage: obj({ events: arr(ref('Event')), nextCursor: nul(str) }),
  EventName: obj({ name: str, count: int }),
  EventPropertyKey: obj({ key: str, type: str, count: int }),
  EventPropertyValue: obj({ value: str, count: int }),

  TrendsResult: obj({
    interval: str, buckets: arr(str), series: arr(series), formula: series,
    previous: obj({ buckets: arr(str), series: arr(series), formula: series }, ['formula']),
  }, ['formula', 'previous']),
  FunnelResult: obj({ order: en('strict', 'loose'), windowSeconds: int, groups: arr(funnelGroup), previous: obj({ groups: arr(funnelGroup) }) }, ['previous']),
  FunnelDroppedResult: obj({ total: int, users: arr(obj({ distinctId: str, sessionId: nul(str), lastEventAt: dt })) }),
  FunnelDropErrorsResult: obj({
    total: int, examined: int, withoutSession: int, affected: int, errors: int, failedRequests: int, rageClicks: int,
    topErrors: arr(obj({ issueId: nul(str), title: str, users: int })),
    topRequests: arr(obj({ method: str, host: nul(str), path: str, status: int, users: int })),
  }),
  RetentionResult: obj({
    period: en('day', 'week'), periods: int,
    cohorts: arr(obj({ date: str, size: int, retained: arr(nul(int)), rates: arr(nul(num)) })), averageRates: arr(nul(num)),
  }),
  PathsResult: obj({
    sessions: int,
    entries: arr(obj({ path: str, sessions: int })), exits: arr(obj({ path: str, sessions: int })),
    transitions: arr(obj({ source: str, target: str, sessions: int })),
    nodes: arr(obj({ id: str, step: int, path: str, sessions: int })), links: arr(obj({ source: str, target: str, value: int })),
  }),
  LifecycleResult: obj({ interval: en('day', 'week'), buckets: arr(str), new: arr(int), returning: arr(int), resurrecting: arr(int), dormant: arr(int) }),
  StickinessResult: obj({ interval: en('day', 'week'), periodLength: int, totalUsers: int, buckets: arr(obj({ active: int, users: int, share: num })) }),
  CorrelationResult: obj({
    successUsers: int, failureUsers: int,
    items: arr(obj({
      kind: en('property', 'event'), key: str, value: str, successWith: int, successWithout: int, failureWith: int, failureWithout: int,
      oddsRatio: num, correlation: en('success', 'failure'),
    }, ['value'])),
    propertiesWithheld: bool,
  }, ['propertiesWithheld']),
  AttributionResult: obj({ conversions: int, rows: arr(obj({ label: str, firstTouch: int, lastTouch: int, revenue: obj({ first: ref('Revenue'), last: ref('Revenue') }) }, ['revenue'])) }),
  RevenueSetting: obj({ event: str, amountProperty: str, currency: str, currencyProperty: str }, ['currency', 'currencyProperty']),
  Revenue: obj(revenueProps),
  RankedRevenue: obj({ value: str, ...revenueProps }),
  RevenueResult: obj({ configured: { ...bool, description: 'False when the project has no revenue setting' }, ...revenueProps, sources: arr(ref('RankedRevenue')), campaigns: arr(ref('RankedRevenue')) }),
  WebResult: obj({
    pageviews: int, visitors: int, sessions: int, avgSessionSeconds: nul(num), bounceRate: nul(num),
    series: arr(obj({ bucket: str, pageviews: int, visitors: int })),
    pages: arr(ranked), entryPages: arr(ranked), sources: arr(ranked), campaigns: arr(ranked), mediums: arr(ranked), terms: arr(ranked),
    contents: arr(ranked), countries: arr(ranked), browsers: arr(ranked), systems: arr(ranked), platforms: arr(ranked),
  }),

  HeatmapPage: obj({ urlPattern: str, clicks: int, pageViewsWithScroll: int }),
  HeatmapClicks: obj({
    urlPattern: str, device: nul(en('desktop', 'mobile')), grid: int, total: int,
    devices: obj({ desktop: int, mobile: int }), points: arr(obj({ x: int, y: int, count: int })),
  }),
  HeatmapScroll: obj({ urlPattern: str, device: nul(en('desktop', 'mobile')), total: int, depth: arr(obj({ pct: int, reached: int, share: num })) }),
  HeatmapFrustration: obj({ path: str, ...frustrationCounts, sessions: int, selectors: arr(obj({ selector: str, ...frustrationCounts })) }),
  HeatmapSnapshot: obj({ sessionId: str, seq: int, showSeq: int, showAt: dt, url: str, href: str, pageViewAt: dt }),
};

export interface ResponseDoc { schema: S; contentType?: string; description?: string }
const json = (schema: S, description?: string): ResponseDoc => ({ schema, description });

/** Success body of each operation, by operationId. 204 answers have none. The AI summary operations are declared by ee/. */
export const RESPONSES: Record<string, ResponseDoc> = {
  projectsList: json(arr(ref('ProjectListItem')), 'The project the key is bound to'),
  projectsGet: json(ref('Project')),
  projectsSnippet: json(ref('ProjectSnippet')),

  analyticsList: json(ref('EventPage')),
  analyticsNames: json(arr(ref('EventName'))),
  analyticsProperties: json(arr(ref('EventPropertyKey'))),
  analyticsPropertyValues: json(arr(ref('EventPropertyValue'))),
  analyticsTrends: json(ref('TrendsResult')),
  analyticsFunnel: json(ref('FunnelResult')),
  analyticsDropped: json(ref('FunnelDroppedResult')),
  analyticsDropErrors: json(ref('FunnelDropErrorsResult')),
  analyticsRetention: json(ref('RetentionResult')),
  analyticsPaths: json(ref('PathsResult')),
  analyticsLifecycle: json(ref('LifecycleResult')),
  analyticsStickiness: json(ref('StickinessResult')),
  analyticsCorrelation: json(ref('CorrelationResult')),
  analyticsAttribution: json(ref('AttributionResult')),
  analyticsWeb: json(ref('WebResult')),
  analyticsRevenue: json(ref('RevenueResult')),

  flagsList: json(arr(ref('Flag')), 'At most 500 flags; the next page cursor is in the X-Next-Cursor header'),
  flagsGet: json(ref('Flag')),
  flagsCreate: json(ref('Flag')),
  flagsUpdate: json(ref('Flag')),
  flagsToggle: json(ref('Flag')),
  flagsRollback: json(ref('Flag')),
  flagsHistory: json(arr(ref('FlagHistoryEntry')), 'The 200 latest versions, newest first'),
  flagsEvaluate: json(ref('FlagEvaluation')),

  cohortsList: json(arr(ref('Cohort'))),
  cohortsGet: json(ref('Cohort')),
  cohortsCreate: json(ref('Cohort')),
  cohortsUpdate: json(ref('Cohort')),
  cohortsRecompute: json(ref('Cohort')),
  cohortsSetMembers: json(ref('Cohort')),
  cohortsMembers: json(ref('CohortMembers')),
  cohortsCsv: { schema: str, contentType: 'text/csv', description: 'One distinct id per line after a distinct_id header' },

  dashboardsList: json(arr(ref('Dashboard'))),
  dashboardsGet: json(ref('Dashboard')),
  dashboardsCreate: json(ref('Dashboard')),
  dashboardsUpdate: json(ref('Dashboard')),
  dashboardsResults: json(arr(ref('DashboardWidgetResult'))),
  annotationsList: json(arr(ref('Annotation')), 'At most 1000 notes, oldest first'),
  annotationsAdd: json(ref('Annotation')),
  annotationsUpdate: json(ref('Annotation')),

  experimentsList: json(arr(ref('ExperimentListItem'))),
  experimentsGet: json(ref('ExperimentDetail')),
  experimentsCreate: json(ref('Experiment')),
  experimentsUpdate: json(ref('Experiment')),
  experimentsEstimate: json(ref('ExperimentEstimate')),
  experimentsStart: json(ref('Experiment')),
  experimentsResults: json(ref('ExperimentResults')),

  issuesList: json(ref('IssuePage')),
  issuesDetail: json(ref('IssueDetail')),
  issuesSetStatus: json(ref('Issue')),
  githubSuspectCommit: json(ref('SuspectResult'), 'The commit that last changed the top in-app frame of the error at the release ref, or why there is none'),
  githubCreateIssue: json(ref('Issue'), 'The issue, with githubIssueNumber and githubIssueUrl'),

  replayList: json(ref('SessionPage')),
  replayDetail: json(ref('SessionDetail')),
  replayChunks: json(arr(ref('ReplayChunkInfo'))),
  replayChunk: { schema: {}, contentType: 'application/json', description: 'One recording chunk, sent gzip-compressed (Content-Encoding: gzip). The content is the recorder\'s own format and is not described here' },
  sessionWorkflowComments: json(arr(ref('SessionComment'))),
  sessionWorkflowAddComment: json(ref('SessionComment')),
  playlistsList: json(arr(ref('SessionPlaylist'))),
  playlistsCreate: json(ref('SessionPlaylist')),
  playlistsUpdate: json(ref('SessionPlaylist')),

  heatmapsPages: json(arr(ref('HeatmapPage'))),
  heatmapsClicks: json(ref('HeatmapClicks')),
  heatmapsScroll: json(ref('HeatmapScroll')),
  heatmapsFrustration: json(arr(ref('HeatmapFrustration'))),
  heatmapsSnapshot: json(ref('HeatmapSnapshot')),
  liveStream: { schema: str, contentType: 'text/event-stream', description: 'Server-sent events: "event" messages carry one event object (see the Event schema), "error" messages carry { message }' },

  shareLinksList: json(arr(ref('ShareLink'))),
  shareLinksCreate: json(ref('ShareLinkCreated')),
  sourcemapsUpload: json(ref('SourcemapUpload')),
  projectSourcemapsReleases: json(arr(ref('SourcemapRelease'))),
};
