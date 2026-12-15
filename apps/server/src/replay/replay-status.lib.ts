import { REPLAY_STATES, type ReplayReason, type ReplayState } from '@sheeptrack/protocol';

/**
 * Why a session has no replay, or an incomplete one (`replay` on the session detail). Pure: the service reads the rows and the
 * project settings, this decides.
 *
 * - available: chunks cover the session.
 * - partial: chunks exist, but with a hole in the sequence, no full snapshot to start from, a start or an end missing compared with
 *   what the visitor did, or a chunk refused by the server.
 * - not_recorded: no chunk and a known reason (the SDK said why, or the server refused the chunks).
 * - expired: removed by the retention purge.
 * - unknown: no chunk and no recorded reason (a session from before this was recorded, or an older SDK). `possible` then lists the
 *   causes the project's current settings and usage make likely.
 */
export type ReplayStatus = 'available' | 'partial' | 'not_recorded' | 'expired' | 'unknown';
export interface ReplayInfo { status: ReplayStatus; reason: ReplayReason | null; possible: ReplayReason[] }

/** Reasons the server records itself (`sessions.replay_refused`). */
export const REFUSAL_REASONS = ['quota', 'too_large', 'no_consent', 'disabled', 'storage_missing'] as const satisfies readonly ReplayReason[];
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/**
 * How much of the visitor's activity may lie outside the chunks before the replay counts as partial. The SDKs start recording a few
 * seconds after the first page view (config, then the lazily loaded recorder) and flush every 5 s, so a live session whose last chunk
 * is still on its way stays "available".
 */
export const EDGE_TOLERANCE_MS = 30_000;
/** Events that prove the visitor was on a visible page, for the coverage check: page and screen views and clicks, which the recorder
 *  captures too while it runs. Everything else can be sent while the recorder rightly has nothing to emit: the web SDK pauses it in a
 *  hidden tab, where timers and polling still send $error, custom events, $network or $console; $web_vitals, $scroll_depth and
 *  $session_end leave when the tab closes. Counting those would mark complete replays of idle or background tabs "partial". */
const ACTIVE = new Set(['$pageview', '$screen', '$autocapture', '$rageclick', '$deadclick', '$errorclick']);
export const isActivity = (name: string) => ACTIVE.has(name);

export const isReplayState = (v: unknown): v is ReplayState => typeof v === 'string' && (REPLAY_STATES as readonly string[]).includes(v);
const isRefusal = (v: unknown): v is RefusalReason => typeof v === 'string' && (REFUSAL_REASONS as readonly string[]).includes(v);

export interface StatusSession { replayState: string | null; replayRefused: string | null; replayPurgedAt: Date | null }
export interface StatusChunk { seq: number; firstTs: Date; lastTs: Date; hasFullSnapshot: boolean }
/** What the project looks like now (for `possible` only). */
export interface ProjectNow {
  replayEnabled: boolean;
  sampleRate: number;
  triggers: boolean;
  /** A consent banner is published (web: without one the SDK never records). */
  banner: boolean;
  /** The org or project replay quota was full in the month the session started. */
  quotaFull: boolean;
  /** 'android' / 'ios' sessions: no banner, no lazily loaded script. */
  mobile: boolean;
}

/** Causes made likely by the current settings, most likely first. */
export function possibleCauses(p: ProjectNow): ReplayReason[] {
  const out: ReplayReason[] = [];
  if (!p.replayEnabled) out.push('disabled');
  if (!p.banner && !p.mobile) out.push('no_banner');
  if (p.quotaFull) out.push('quota');
  if (p.triggers) out.push('trigger_not_met');
  if (p.sampleRate < 1) out.push('not_sampled');
  if (p.banner || p.mobile) out.push('no_consent');
  if (!p.mobile) out.push('script_blocked');
  return out;
}

/**
 * True when the chunks miss part of the session: hole, no starting snapshot, or a recording much shorter than the visitor's activity.
 * Durations are compared, not positions: the server shifts event times of a device whose clock runs ahead (sent_at) and clamps
 * chunk times to the upload time, so the two can be offset by a minute or two while their lengths still agree.
 */
export function isPartial(chunks: StatusChunk[], activity: { first: Date; last: Date } | null): boolean {
  if (!chunks.length) return false;
  const sorted = [...chunks].sort((a, b) => a.seq - b.seq);
  // The SDKs number a session's chunks from 0 and the first one always holds a full snapshot: anything else means the start is lost.
  if (sorted[0].seq !== 0 || !sorted[0].hasFullSnapshot) return true;
  for (let i = 1; i < sorted.length; i++) if (sorted[i].seq !== sorted[i - 1].seq + 1) return true;
  if (activity) {
    const from = Math.min(...sorted.map((c) => c.firstTs.getTime()));
    const to = Math.max(...sorted.map((c) => c.lastTs.getTime()));
    if (activity.last.getTime() - activity.first.getTime() - (to - from) > EDGE_TOLERANCE_MS) return true;
  }
  return false;
}

/** `project` is read lazily: only an 'unknown' session needs the settings and usage. Null (share links) leaves `possible` empty. */
export async function replayInfo(s: StatusSession, chunks: StatusChunk[], activity: { first: Date; last: Date } | null, project: (() => Promise<ProjectNow>) | null): Promise<ReplayInfo> {
  const refused = isRefusal(s.replayRefused) ? s.replayRefused : null;
  const state = isReplayState(s.replayState) && s.replayState !== 'on' ? s.replayState : null;
  if (chunks.length) {
    if (!refused && !isPartial(chunks, activity)) return { status: 'available', reason: null, possible: [] };
    return { status: 'partial', reason: refused ?? state, possible: [] };
  }
  if (s.replayPurgedAt) return { status: 'expired', reason: 'expired', possible: [] };
  const reason = refused ?? state;
  if (reason) return { status: 'not_recorded', reason, possible: [] };
  return { status: 'unknown', reason: null, possible: project ? possibleCauses(await project()) : [] };
}

/**
 * What a share link holder sees: the status only. The reason and the likely causes come from the organization's settings and usage
 * (replay switch, sample rate, quota reached, consent), which belong to the project's members, not to whoever holds the link.
 */
export const forShareLink = (info: ReplayInfo): ReplayInfo => ({ status: info.status, reason: null, possible: [] });
