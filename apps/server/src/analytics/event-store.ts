import type { AttributionResult, AttributionSpec } from './sql/acquisition.js';
import type { CohortDefinition, ExposureSpec, GoalReach, ReachSpec, VariantOutcome } from './sql/cohort.js';
import type { Filters, Scope } from './sql/common.js';
import type { CorrelationResult, CorrelationSpec } from './sql/correlation.js';
import type { EventRow, FrustrationRow, HeatmapDevice, HeatmapRow, ListSpec, PageSession, LiveCursor } from './sql/events.js';
import type { DroppedUser, FunnelResult, FunnelSpec } from './sql/funnel.js';
import type { LifecycleResult, LifecycleSpec, StickinessResult, StickinessSpec } from './sql/lifecycle.js';
import type { PathsResult, PathsSpec } from './sql/paths.js';
import type { RetentionResult, RetentionSpec } from './sql/retention.js';
import type { TrendsResult, TrendsSpec } from './sql/trends.js';
import type { WebResult, WebSpec } from './sql/web.js';

/**
 * Read side of the event table. Every analytics feature goes through this contract, so the Postgres
 * implementation (PgEventStore, raw parameterized SQL) can be swapped for ClickHouse without touching callers.
 * Users are always identified by their unified id (anonymous ids merged through identity_links, FR-ADV-01).
 */
export abstract class EventStore {
  abstract list(s: Scope, q: ListSpec): Promise<{ events: EventRow[]; nextCursor: string | null }>;
  abstract names(s: Scope, f: Filters, search: string | undefined, limit: number): Promise<{ name: string; count: number }[]>;
  abstract propertyKeys(s: Scope, f: Filters, eventName?: string): Promise<{ key: string; type: string; count: number }[]>;
  abstract propertyValues(s: Scope, f: Filters, key: string, eventName?: string, limit?: number): Promise<{ value: string; count: number }[]>;
  /** Events that arrived after `after` (first call: the latest `limit`). */
  abstract live(s: Scope, after: LiveCursor | null, limit: number, env?: string): Promise<{ events: EventRow[]; cursor: LiveCursor | null }>;

  abstract trends(s: Scope, q: TrendsSpec): Promise<TrendsResult>;
  abstract funnel(s: Scope, q: FunnelSpec): Promise<FunnelResult>;
  abstract funnelDropped(s: Scope, q: FunnelSpec, step: number, limit: number, offset: number): Promise<{ total: number; users: DroppedUser[] }>;
  abstract retention(s: Scope, q: RetentionSpec): Promise<RetentionResult>;
  abstract paths(s: Scope, q: PathsSpec): Promise<PathsResult>;
  abstract lifecycle(s: Scope, q: LifecycleSpec): Promise<LifecycleResult>;
  abstract stickiness(s: Scope, q: StickinessSpec): Promise<StickinessResult>;
  abstract correlation(s: Scope, q: CorrelationSpec): Promise<CorrelationResult>;
  abstract attribution(s: Scope, q: AttributionSpec): Promise<AttributionResult>;
  abstract web(s: Scope, q: WebSpec): Promise<WebResult>;

  /** Unified ids that currently match a dynamic cohort definition (at most `limit`). */
  abstract cohortUids(s: Scope, d: CohortDefinition, limit: number): Promise<string[]>;
  /** Per variant: exposed users ($feature_flag_called) and how many reached the goal afterwards. */
  abstract exposureOutcomes(s: Scope, q: ExposureSpec): Promise<VariantOutcome[]>;
  /** Traffic and goal rate of a period, to size an experiment before it starts. */
  abstract goalReach(s: Scope, q: ReachSpec): Promise<GoalReach>;

  abstract frustration(s: Scope, f: Filters, limit: number): Promise<FrustrationRow[]>;
  /** One local day (YYYY-MM-DD) of click / scroll heatmap bins. */
  abstract heatmapDay(s: Scope, day: string): Promise<HeatmapRow[]>;
  /** `pathRegex` applies to the stored path (st_url_path). */
  abstract pageSessions(s: Scope, pathRegex: string, limit: number, device?: HeatmapDevice): Promise<PageSession[]>;
}
