import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { defer, firstValueFrom } from 'rxjs';
import { apiUrl, seg } from './api';
import { ShareGrants } from './share-grants';
import { Filters, dayEnd, dayStart, localDay, orderedDates, shiftDays } from './filters';

// ---- period helpers (shared by overview, events, sessions, errors) ----
export interface Bounds { from: Date; to: Date }
const H = 3600_000, D = 24 * H;
/** Up to 48 h (one extra hour: a two-day custom range spans 49 h when the clocks go back) the chart has one point per hour, beyond it one per day. */
export const HOURLY_MAX = 2 * D + H;
const SPAN: Record<string, number> = { '1h': H, '24h': D };
const DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };

/**
 * Global range filter -> [from, to). `tz` is the project's time zone: the charts are cut into its days, so "last 7 days" and custom days
 * start at midnight there (the browser's zone while the project is unknown). "Last 7 days" is today and the 6 days before, as `lastDays`
 * on the server. Custom ranges are whole days (`to` inclusive in the UI, so the end is the next midnight). Bounds given the wrong way round
 * are swapped; a custom range with only `from` runs up to now (same as the server query, see toQueryFilters); without a usable `from` it
 * shows the default 7 days.
 */
export function rangeBounds(f: Pick<Filters, 'range' | 'from' | 'to'>, now = new Date(), tz?: string): Bounds {
  if (f.range === 'custom' && f.from) {
    const [a, b] = orderedDates(f.from, f.to);
    const from = dayStart(a, tz), end = b ? dayEnd(b, tz) : null;
    if (from && (end || !b)) return { from, to: end ?? new Date(Math.max(now.getTime(), dayEnd(a, tz)!.getTime())) }; // open-ended: up to now, but never before the end of `from` (future date: that one day)
  }
  if (SPAN[f.range]) return { from: new Date(now.getTime() - SPAN[f.range]), to: now };
  return { from: shiftDays(dayStart(localDay(new Date(now.getTime() - 1), tz), tz)!, 1 - (DAYS[f.range] ?? 7), tz), to: now };
}
/**
 * The period to compare with. A period of days (a day or more, from midnight) moves back by the calendar days it touches, so both start at
 * midnight, and one still running is compared up to the same time of day. Any other moves back by its own length. Same rule as
 * `previousPeriod` on the server.
 */
export function previousBounds(b: Bounds, tz?: string): Bounds {
  const len = b.to.getTime() - b.from.getTime(), first = localDay(b.from, tz);
  if (len < 23 * H || dayStart(first, tz)!.getTime() !== b.from.getTime()) return { from: new Date(b.from.getTime() - len), to: b.from }; // 23 h: the day the clocks go forward
  const days = (Date.parse(localDay(new Date(b.to.getTime() - 1), tz)) - Date.parse(first)) / D + 1;
  return { from: shiftDays(b.from, -days, tz), to: shiftDays(b.to, -days, tz) };
}
export const bucketUnit = (b: Bounds): 'hour' | 'day' => (b.to.getTime() - b.from.getTime() <= HOURLY_MAX ? 'hour' : 'day');
/** Relative change in %, null when there is nothing to compare with. */
export const deltaPct = (cur: number, prev: number): number | null => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

// ---- API shapes (camelCase; checked against the server sources) ----
export interface Ranked { value: string; pageviews: number; visitors: number }
export interface WebResult {
  pageviews: number; visitors: number; sessions: number; avgSessionSeconds: number | null; bounceRate: number | null;
  series: { bucket: string; pageviews: number; visitors: number }[];
  pages: Ranked[]; entryPages: Ranked[]; sources: Ranked[]; campaigns: Ranked[]; mediums: Ranked[]; terms: Ranked[]; contents: Ranked[]; countries: Ranked[]; browsers: Ranked[]; systems: Ranked[]; platforms: Ranked[];
}
export interface SeriesResult { id: string; label: string; data: (number | null)[]; total: number | null }
export interface TrendsResult { interval: string; buckets: string[]; series: SeriesResult[]; previous?: { buckets: string[]; series: SeriesResult[] } }
export interface TrendSeries { id: string; event: string; math?: 'total' | 'unique' }
export interface PropFilter { key: string; op: 'eq' | 'neq' | 'contains' | 'set' | 'not_set'; value?: string }

export interface EventRow { id: string; ts: string; name: string; distinctId: string; personId: string; sessionId: string | null; environment: string; props: Record<string, unknown> }
export interface SessionRow {
  /** null when the caller may not see personal data (custom role without view_personal_data). */
  id: string; distinctId: string | null; environment: string; startedAt: string; endedAt: string; durationMs: number; entryUrl: string | null;
  platform: string | null; os: string | null; appVersion: string | null; country: string | null; errorCount: number; hasReplay: boolean; bytes: number;
  /** Frustration signals (absent on older servers); `viewed` only for a signed-in user. */
  rageClicks?: number; deadClicks?: number; errorClicks?: number; frustrationScore?: number; viewed?: boolean;
  /** The visit is happening now: its recording is still arriving (absent on older servers and share links). */
  live?: boolean;
}
export type PlaylistKind = 'filters' | 'collection';
export interface Playlist {
  id: string; name: string; kind: PlaylistKind; filters: Record<string, string>; createdBy: string | null; createdAt: string; updatedAt: string;
  sessionCount: number | null; contains?: boolean;
}
export interface SessionComment { id: string; sessionId: string; offsetMs: number; text: string; createdAt: string; author: { id: string; name: string } | null }
/** distinctId and props are null (props trimmed to technical keys) when the caller may not see personal data. */
export interface TimelineEvent { id: string; ts: string; name: string; distinctId: string | null; props: Record<string, unknown> | null }
/** Events left out of a very long session: `count` of them, between `events[afterIndex]` and the next one (`from`/`to` bound the gap). */
export interface TimelineOmitted { count: number; afterIndex: number; from: string; to: string }
export interface SessionDetail { session: SessionRow; events: TimelineEvent[]; truncated?: boolean; totalEvents?: number; omitted?: TimelineOmitted | null }
/** hasFullSnapshot: a checkpoint, playback can start from this chunk (absent from older servers). */
export interface ChunkInfo { seq: number; kind: 'dom' | 'frames'; bytes: number; firstTs: string; lastTs: string; hasFullSnapshot?: boolean }
/** What a visit received since `asOf` of the previous answer. Entries can come twice: events are told apart by id, chunks by seq. */
export interface LiveUpdates {
  /** false: the live view is switched off for the project. */
  enabled: boolean; live: boolean; asOf: string;
  /** Time since the last chunk arrived. */
  silentMs: number | null;
  session: SessionRow; chunks: ChunkInfo[]; events: TimelineEvent[];
  /** Too many events for one answer: load the session again. */
  overflow: boolean;
}
export type IssueStatus = 'open' | 'resolved' | 'ignored' | 'regressed';
export interface Issue {
  id: string; fingerprint: string; title: string; status: IssueStatus; firstSeen: string; lastSeen: string; count: number;
  lastVersion: string | null; versions: string[]; resolvedVersion: string | null;
  /** Latest occurrence inside a session with a replay (list only): open the replay at `ts`. */
  replay?: { sessionId: string; ts: string } | null;
  /** Over the period (list only): people affected, the page that reaches most of them, how many pages there are, and what the last visitor saw. */
  people?: number; pages?: IssuePlace[]; pageCount?: number; seen?: IssueSeen | null;
  /** Linked GitHub issue. pending = being created; gone = deleted on GitHub (it can be created again). Absent on older servers. */
  githubIssueNumber?: number | null; githubIssueUrl?: string | null; githubState?: 'pending' | 'open' | 'closed' | 'gone' | null; githubClaimedAt?: string | null;
}
export interface IssuePlace { path: string; people: number; occurrences: number }
/** Facts recorded around the latest occurrence; never a cause. */
export type IssueSeen =
  | { kind: 'blocked' | 'repeated' | 'click'; button: boolean }
  | { kind: 'request'; status: number; path: string; afterClick: boolean };
export interface Occurrence { id: string; ts: string; distinctId: string | null; sessionId: string | null; release: string | null; message: string | null; stack: string | null; stackResolved: string | null; url: string | null }
export interface IssueSession {
  id: string; distinctId: string | null; startedAt: string; durationMs: number; errorCount: number; hasReplay: boolean; platform: string | null; appVersion: string | null; country: string | null;
  /** First occurrence of the issue in this session, and how many times it happened there. */
  errorAt?: string; occurrences?: number;
}
/** Commit that last changed the line of the top in-app frame at the release (GitHub blame): login only, no e-mail. `reason` says why there is none. */
export interface SuspectCommit {
  commit: { sha: string; authorLogin: string | null; message: string; committedAt: string | null; url: string } | null;
  reason: 'not_linked' | 'no_release' | 'no_frame' | 'not_found' | 'paused' | 'unavailable' | null;
  frame: { path: string; line: number; ref: string } | null;
  pausedUntil?: string | null;
}
export interface IssueDetail {
  issue: Issue; occurrences: Occurrence[]; sessions: IssueSession[];
  /** Absent on older servers. */
  impact?: { people: number; occurrences: number; pages: IssuePlace[]; pageCount: number }; seen?: IssueSeen | null;
}
export type SegmentTone = 'good' | 'bad' | 'neutral';
export interface AiSummary {
  sessionId: string; summary: string; intent: string; outcome: 'success' | 'failure' | 'unclear';
  frictions: { t: number; text: string }[]; reproSteps: string[]; segments: { startMs: number; endMs: number; tone: SegmentTone; label: string }[];
  model: string; lang: 'fr' | 'en' | null; createdAt: string;
}
/** Summaries the organization generated this UTC month against the operator's monthly cap. */
export interface AiUsage { used: number; cap: number; period: string; resetsAt: string }
export type AiSummaryState =
  | { status: 'not_configured'; usage: AiUsage }
  | { status: 'none'; usage: AiUsage }
  | { status: 'ready'; summary: AiSummary; usage: AiUsage };
export interface Page<T> { items: T[]; nextCursor: string | null }
export interface ShareInfo { kind: 'replay' | 'project'; projectId: string; expiresAt: string | null; hasPassword?: boolean; session?: SessionRow; events?: TimelineEvent[] }
export interface ShareLink { id: string; token: string; url: string; expiresAt: string | null; hasPassword?: boolean }
/** Proof that the password of a share link was typed, sent back in the X-Share-Unlock header (never in the URL). */
export interface ShareGrant { grant: string; expiresAt: string }

/** Drops empty values so a query object can be passed as-is. */
export function toParams(q: Record<string, string | number | boolean | null | undefined>): HttpParams {
  let p = new HttpParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p = p.set(k, String(v));
  return p;
}

type Q = Record<string, string | number | boolean | null | undefined>;

/** Typed calls of the observation views (overview, events, sessions, errors, share). All promise based, for `resource()`. */
@Injectable({ providedIn: 'root' })
export class ObserveApi {
  private readonly http = inject(HttpClient);
  // `defer`: a path the choke point refuses (an id of `.` or `..` from a hand-edited link) is a rejected promise like any failed call, not an exception thrown at the call site.
  private get = <T>(path: string, q: Q = {}) => firstValueFrom(defer(() => this.http.get<T>(apiUrl(path), { params: toParams(q) })));
  private post = <T>(path: string, body: unknown) => firstValueFrom(defer(() => this.http.post<T>(apiUrl(path), body)));
  private del = (path: string) => firstValueFrom(defer(() => this.http.delete<void>(apiUrl(path))));
  private patch = <T>(path: string, body: unknown) => firstValueFrom(defer(() => this.http.patch<T>(apiUrl(path), body)));
  private p = (id: string) => `/projects/${seg(id)}`;
  private readonly grants = inject(ShareGrants);
  /** A public share route, with the unlock grant of the link when its password was typed in this tab. */
  private shareGet = <T>(token: string, path: string, q: Q = {}) => {
    const grant = this.grants.get(token);
    return firstValueFrom(defer(() => this.http.get<T>(apiUrl(`/share/${seg(token)}${path}`), { params: toParams(q), headers: grant ? { 'X-Share-Unlock': grant } : {} })));
  };

  static filters(b: Bounds, env: string | null, version: string | null, cohorts: { cohortIds?: string[]; excludeCohortIds?: string[] } = {}) {
    return { dateFrom: b.from.toISOString(), dateTo: b.to.toISOString(), ...(env ? { environment: env } : {}), ...(version ? { appVersion: version } : {}), ...cohorts };
  }
  web(project: string, filters: object, interval: 'hour' | 'day') { return this.post<WebResult>(`${this.p(project)}/analytics/web`, { interval, filters }); }
  trends(project: string, filters: object, interval: 'hour' | 'day', series: TrendSeries[], compare = true) {
    return this.post<TrendsResult>(`${this.p(project)}/analytics/trends`, { interval, series, compare, filters });
  }

  events(project: string, q: Q) { return this.get<{ events: EventRow[]; nextCursor: string | null }>(`${this.p(project)}/events`, q); }
  eventNames(project: string, q?: string) { return this.get<{ name: string; count: number }[]>(`${this.p(project)}/events/names`, { q }); }
  eventProps(project: string, event?: string) { return this.get<{ key: string; type: string; count: number }[]>(`${this.p(project)}/events/properties`, { event }); }
  propValues(project: string, key: string, event?: string) { return this.get<{ value: string; count: number }[]>(`${this.p(project)}/events/property-values`, { key, event }); }

  sessions(project: string, q: Q) { return this.get<Page<SessionRow>>(`${this.p(project)}/sessions`, q); }
  session(project: string, id: string) { return this.get<SessionDetail>(`${this.p(project)}/sessions/${seg(id)}`); }
  chunks(project: string, id: string) { return this.get<ChunkInfo[]>(`${this.p(project)}/sessions/${seg(id)}/replay`); }
  chunk(project: string, id: string, seq: number) { return this.get<unknown>(`${this.p(project)}/sessions/${seg(id)}/replay/${seq}`); }
  liveUpdates(project: string, id: string, since?: string) { return this.get<LiveUpdates>(`${this.p(project)}/sessions/${seg(id)}/live`, { since }); }
  aiSummary(project: string, id: string) { return this.get<AiSummaryState>(`${this.p(project)}/sessions/${seg(id)}/ai-summary`); }
  generateAiSummary(project: string, id: string, lang: 'fr' | 'en') { return this.post<AiSummaryState>(`${this.p(project)}/sessions/${seg(id)}/ai-summary`, { lang }); }
  deleteSession(project: string, id: string) { return this.del(`${this.p(project)}/sessions/${seg(id)}`); }
  markViewed(project: string, id: string) { return this.post<void>(`${this.p(project)}/sessions/${seg(id)}/view`, {}); }
  comments(project: string, id: string) { return this.get<SessionComment[]>(`${this.p(project)}/sessions/${seg(id)}/comments`); }
  addComment(project: string, id: string, offsetMs: number, text: string) {
    return this.post<SessionComment>(`${this.p(project)}/sessions/${seg(id)}/comments`, { offsetMs: Math.max(0, Math.round(offsetMs)), text });
  }
  deleteComment(project: string, id: string, commentId: string) {
    return this.del(`${this.p(project)}/sessions/${seg(id)}/comments/${seg(commentId)}`);
  }
  playlists(project: string, sessionId?: string) { return this.get<Playlist[]>(`${this.p(project)}/session-playlists`, { sessionId }); }
  createPlaylist(project: string, body: { name: string; kind: PlaylistKind; filters?: Record<string, string> }) { return this.post<Playlist>(`${this.p(project)}/session-playlists`, body); }
  renamePlaylist(project: string, id: string, name: string) { return this.patch<Playlist>(`${this.p(project)}/session-playlists/${seg(id)}`, { name }); }
  deletePlaylist(project: string, id: string) { return this.del(`${this.p(project)}/session-playlists/${seg(id)}`); }
  addToPlaylist(project: string, id: string, sessionId: string) { return this.post<void>(`${this.p(project)}/session-playlists/${seg(id)}/items`, { sessionId }); }
  removeFromPlaylist(project: string, id: string, sessionId: string) {
    return this.del(`${this.p(project)}/session-playlists/${seg(id)}/items/${seg(sessionId)}`);
  }
  createShare(project: string, sessionId: string, expiresInDays: number, password?: string) {
    return this.post<ShareLink>(`${this.p(project)}/share-links`, { targetKind: 'replay', targetId: sessionId, expiresInDays, ...(password ? { password } : {}) });
  }

  issues(project: string, q: Q) { return this.get<Page<Issue>>(`${this.p(project)}/issues`, q); }
  issue(project: string, id: string, period: { from?: string; to?: string; version?: string } = {}) { return this.get<IssueDetail>(`${this.p(project)}/issues/${seg(id)}`, { limit: 30, ...period }); }
  setIssueStatus(project: string, id: string, status: 'open' | 'resolved' | 'ignored') {
    return this.patch<Issue>(`${this.p(project)}/issues/${seg(id)}`, { status });
  }
  /** Commit that last changed the top in-app frame of an error, at its release (GitHub blame). */
  suspectCommit(project: string, id: string) { return this.get<SuspectCommit>(`${this.p(project)}/issues/${seg(id)}/suspect-commit`); }
  /** Opens (or returns the existing) GitHub issue of an error in the project's linked repo. */
  createGithubIssue(project: string, id: string) { return this.post<Issue>(`${this.p(project)}/issues/${seg(id)}/github`, {}); }

  shareInfo(token: string) { return this.shareGet<ShareInfo>(token, ''); }
  /** Checks the password of a share link (401 wrong_password, 429 too many tries) and keeps the grant for this tab. */
  async unlockShare(token: string, password: string): Promise<void> {
    const g = await this.post<ShareGrant>(`/share/${seg(token)}/unlock`, { password });
    this.grants.set(token, g);
  }
  shareSessions(token: string, q: Q) { return this.shareGet<Page<SessionRow>>(token, '/sessions', q); }
  shareSession(token: string, id: string) { return this.shareGet<SessionDetail>(token, `/sessions/${seg(id)}`); }
  shareChunks(token: string, id: string) { return this.shareGet<ChunkInfo[]>(token, `/sessions/${seg(id)}/replay`); }
  shareChunk(token: string, id: string, seq: number) { return this.shareGet<unknown>(token, `/sessions/${seg(id)}/replay/${seq}`); }
}
