// SheepTrack ingestion protocol v1 — the single contract shared by the server and every SDK (FR-COL-19).
// Kotlin and future SDKs port these shapes 1:1; see docs/PROTOCOL.md for transport rules.

export * from './flags.js';
export * from './strict.js';

/** Values of the reserved `platform` property. */
export const PLATFORMS = ['web', 'android', 'ios', 'capacitor', 'flutter'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const CONSENT_CATEGORIES = ['necessary', 'analytics', 'replay', 'personalization', 'marketing'] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];

/** Consent state attached to every batch and replay chunk; the server re-checks it against consent_logs (FR-CMP-08). */
/**
 * Strict exempt measurement: the only event types sent while a visitor of a project with exempt measurement on has not accepted
 * analytics (page or screen views, clicks, scroll depth). The SDK marks those events with `props.$strict: true`; the server keeps
 * only the major browser and OS versions for them, and never reads the mark as a reason to keep more.
 */
export const STRICT_EVENTS: readonly string[] = ['$pageview', '$screen', '$autocapture', '$scroll_depth'];

export interface ConsentState {
  /** Anonymous consent identifier, the key of consent_logs. Absent = no choice made yet (= refusal). */
  id?: string;
  /** consent_configs.version the choice was made against. */
  version?: number;
  categories: Partial<Record<ConsentCategory, boolean>>;
}

export interface IngestEvent {
  /** UUIDv7, idempotency key (FR-COL-07). */
  id: string;
  /** '$pageview', '$screen', '$autocapture', '$identify', '$error', '$feature_flag_called', '$web_vitals', '$rageclick', '$deadclick', '$errorclick' (click followed by an error within 1 s: selector, x, y, fingerprint, type), '$network', '$console', or custom. */
  event: string;
  /** ISO 8601 client timestamp. */
  ts: string;
  distinct_id: string;
  /** true once identify() was called: requires consent.categories.personalization (FR-CMP-02/08). */
  identified?: boolean;
  /** Set on '$identify' only: the anonymous id being merged (FR-ADV-01). */
  anonymous_id?: string;
  session_id?: string;
  environment?: 'prod' | 'dev';
  /** Free properties. Reserved: url, screen (mobile screen name), referrer, utm_*, lang, viewport_w/h, os, os_version, browser, browser_version,
   *  device_model, platform ('web'|'android'|'ios'|'capacitor'|'flutter'), app_version, app_build, network, orientation,
   *  $replay (ReplayState: the SDK's replay decision, sent on '$pageview' / '$screen' and on the next event after it changes). */
  props?: Record<string, unknown>;
  /** Only on '$identify': person traits. */
  traits?: Record<string, unknown>;
}

/** POST /i/v1/events — body JSON, optionally gzip (detected by magic bytes 1f 8b, Content-Encoding optional). */
export interface EventBatch {
  api_key: string;
  sent_at: string;
  consent?: ConsentState;
  batch: IngestEvent[];
}

/** POST /i/v1/replay/{session_id}/chunks?key=&seq=  — body = gzip(JSON.stringify(DomChunk)). */
export interface DomChunk {
  distinct_id: string;
  consent: ConsentState;
  first_ts: number; // epoch ms
  last_ts: number;
  /** rrweb events as emitted by the recorder (already masked client-side). */
  events: unknown[];
}

/** POST /i/v1/replay/{session_id}/frames?key=&seq= — body = gzip(JSON.stringify(FramesChunk)). */
export interface FramesChunk {
  distinct_id: string;
  consent: ConsentState;
  first_ts: number;
  last_ts: number;
  /** Screenshots already masked on device (FR-RPK-04). */
  frames: { ts: number; w: number; h: number; mime: 'image/webp' | 'image/jpeg'; data: string /* base64 */ }[];
  /** Timeline events shown with the frames: touches, navigation, logs, errors. Touch data x, y are in frame pixels (w × h). */
  events: { ts: number; type: 'touch' | 'screen' | 'orientation' | 'log' | 'error' | 'network'; data: Record<string, unknown> }[];
}

/** POST /i/v1/consent */
export interface ConsentRecord {
  api_key: string;
  consent_id: string;
  policy_version: number;
  choices: Partial<Record<ConsentCategory, boolean>>;
  source: 'banner' | 'api' | 'sheet' | 'withdraw';
}

/** GET /i/v1/config?key= */
export interface RemoteConfig {
  project_id: string;
  environment_default: 'prod' | 'dev';
  sampling: { events: number; sessions: number }; // 0..1
  replay: {
    enabled: boolean;
    sample_rate: number; // 0..1
    triggers?: { on_error?: boolean; events?: string[]; url_patterns?: string[] };
    mask: { all_inputs: boolean; text_selector?: string; block_selector: string; ignore_url_params: string[] };
    wifi_only?: boolean;
    /** Console levels the web SDK captures as $console (project setting); absent = SDK default (warn, error). */
    console?: ('log' | 'info' | 'warn' | 'error' | 'debug')[] | false;
    /** Canvas content as WebP images at a low frame rate (off by default: heavier chunks). */
    canvas?: boolean;
    /** Merge cross-origin iframes that also load the SDK (rrweb recordCrossOriginIframes). */
    cross_origin_iframes?: boolean;
    /** Origins allowed to receive a framed child's events (rrweb posts them with targetOrigin '*'). Empty: a framed page records itself. */
    iframe_parent_origins?: string[];
  };
  consent: {
    enabled: boolean;
    version: number;
    /** Exemption mode FR-CMP-04: anonymous audience measurement without consent. */
    exempt_analytics: boolean;
    respect_gpc: boolean;
    validity_days: number;
    regions: 'eu' | 'always';
    categories: { key: ConsentCategory; required: boolean }[];
    /** refuse_measurement: label of the banner's own "refuse the exempt measurement too" control (filled by the server when exempt_analytics is on). */
    texts: Record<string /* lang */, { title: string; body: string; accept_all: string; reject_all: string; customize: string; save: string; manage: string; refuse_measurement?: string; categories: Partial<Record<ConsentCategory, { label: string; description: string }>> }>;
    style: { primary?: string; background?: string; text?: string; font?: string; position?: 'bottom' | 'bottom-left' | 'center'; logo_url?: string };
  } | null;
  /**
   * Settings of a project that publishes no banner (or switched it off): what the measurement without a banner follows. Absent when a
   * banner is served (its own settings apply) or nothing was ever published (GPC and Do Not Track are then respected).
   * A separate field: an older SDK reads `consent: null` as "no banner" and must keep doing so.
   */
  measurement?: { exempt_analytics: boolean; respect_gpc: boolean; validity_days: number } | null;
  flags_etag: string;
}

/** POST /i/v1/flags — server-side evaluation (also for server_only flags). */
export interface FlagsRequest {
  api_key: string;
  distinct_id: string;
  environment?: 'prod' | 'dev';
  properties?: Record<string, unknown>;
}
export interface FlagsResponse {
  flags: Record<string, { enabled: boolean; variant?: string; payload?: unknown }>;
}

/**
 * Why a session has no (or an incomplete) replay. SDK side: what `$replay` reports. Server side: refusals at upload (quota, too_large,
 * no_consent, disabled), retention (expired) and a blob lost from storage (storage_missing).
 */
export type ReplayReason = 'disabled' | 'no_consent' | 'no_banner' | 'out_of_region' | 'not_sampled' | 'trigger_not_met' | 'paused' | 'script_blocked'
  | 'quota' | 'too_large' | 'expired' | 'storage_missing' | 'wifi_only';
export const REPLAY_REASONS: readonly ReplayReason[] = ['disabled', 'no_consent', 'no_banner', 'out_of_region', 'not_sampled', 'trigger_not_met', 'paused', 'script_blocked',
  'quota', 'too_large', 'expired', 'storage_missing', 'wifi_only'];
/** The `$replay` event property: 'on' when the SDK records, otherwise the reason it does not. */
export type ReplayState = 'on' | 'disabled' | 'no_consent' | 'no_banner' | 'out_of_region' | 'not_sampled' | 'trigger_not_met' | 'paused' | 'script_blocked' | 'wifi_only';
export const REPLAY_STATES: readonly ReplayState[] = ['on', 'disabled', 'no_consent', 'no_banner', 'out_of_region', 'not_sampled', 'trigger_not_met', 'paused', 'script_blocked', 'wifi_only'];

/** Ingestion limits (defaults, configurable). */
export const LIMITS = {
  eventBatchBytes: 1_048_576,
  replayChunkBytes: 2_097_152,
  /** Default when the plan sets no ingest_rps; GET config and flag definitions (cached) are not counted. */
  requestsPerSecondPerKey: 100,
} as const;
