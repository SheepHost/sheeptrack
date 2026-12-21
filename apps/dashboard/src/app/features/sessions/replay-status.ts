// Why a session has no (or an incomplete) replay: the optional `replay` field of the session detail (newer servers),
// turned into one sentence, an action when the project can do something about it, and the other possible causes.

export type ReplayReason = 'disabled' | 'no_consent' | 'no_banner' | 'out_of_region' | 'not_sampled' | 'trigger_not_met' | 'paused' | 'script_blocked' | 'quota' | 'too_large' | 'expired' | 'storage_missing' | 'wifi_only';
export type ReplayStatus = 'available' | 'partial' | 'not_recorded' | 'expired' | 'unknown';
export interface ReplayInfo { status: ReplayStatus; reason: ReplayReason | null; possible: ReplayReason[] }

export const REPLAY_REASONS: readonly ReplayReason[] = ['disabled', 'no_consent', 'no_banner', 'out_of_region', 'not_sampled', 'trigger_not_met', 'paused', 'script_blocked', 'quota', 'too_large', 'expired', 'storage_missing', 'wifi_only'];
const STATUSES: readonly ReplayStatus[] = ['available', 'partial', 'not_recorded', 'expired', 'unknown'];

/** What the project can do about a cause: a page of the dashboard. Causes nobody can act on (the visitor's choice) have none. */
const ACTIONS: Partial<Record<ReplayReason, string>> = {
  disabled: '/settings/project',
  no_banner: '/settings/consent',
  out_of_region: '/settings/consent',
  not_sampled: '/settings/project',
  trigger_not_met: '/settings/project',
  paused: '/organization',
  script_blocked: '/settings/install',
  quota: '/organization',
  expired: '/settings/project',
};

/** Causes listed when the server says nothing (older server), most frequent first. */
export const GENERIC_CAUSES: readonly ReplayReason[] = ['no_consent', 'not_sampled', 'disabled', 'quota', 'script_blocked', 'expired'];

/** Reads the field defensively: the response comes from a server that may be older or newer than this dashboard. */
export function replayInfo(detail: unknown): ReplayInfo | null {
  const r = (detail as { replay?: unknown } | null)?.replay;
  if (!r || typeof r !== 'object') return null;
  const o = r as Record<string, unknown>;
  const status = STATUSES.includes(o['status'] as ReplayStatus) ? (o['status'] as ReplayStatus) : 'unknown';
  const reason = REPLAY_REASONS.includes(o['reason'] as ReplayReason) ? (o['reason'] as ReplayReason) : null;
  const possible = Array.isArray(o['possible']) ? [...new Set(o['possible'].filter((x): x is ReplayReason => REPLAY_REASONS.includes(x as ReplayReason)))] : [];
  return { status, reason: reason ?? (status === 'expired' ? 'expired' : null), possible };
}

export interface MissingView {
  /** The known cause, or null when it is not known. */
  reason: ReplayReason | null;
  /** Page where the project can fix it, when there is one. */
  action: string | null;
  /** Other causes worth checking: inferred from the project's settings when the cause is unknown, the generic list otherwise. */
  others: ReplayReason[];
  /** The others are guesses from the current settings (the server said it does not know), not a generic list. */
  inferred: boolean;
}

/** No replay at all (no chunk): the exact reason when known, otherwise the possible causes. */
export function missingView(info: ReplayInfo | null): MissingView {
  if (info?.reason) return { reason: info.reason, action: ACTIONS[info.reason] ?? null, others: GENERIC_CAUSES.filter((c) => c !== info.reason), inferred: false };
  if (info?.possible.length) return { reason: null, action: null, others: info.possible, inferred: true };
  return { reason: null, action: null, others: [...GENERIC_CAUSES], inferred: false };
}

export const actionFor = (reason: ReplayReason): string | null => ACTIONS[reason] ?? null;
