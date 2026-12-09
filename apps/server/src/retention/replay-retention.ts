/** Longest replay retention a project can set without the `extended_replay` module. */
export const BASE_REPLAY_MAX_DAYS = 90;
/** Bounds of the extended duration (paid module `extended_replay`): strictly beyond the base maximum, up to two years. */
export const EXTENDED_REPLAY_MIN_DAYS = BASE_REPLAY_MAX_DAYS + 1;
export const EXTENDED_REPLAY_MAX_DAYS = 730;
/** After an organization loses the module, replays older than the base duration are kept this long before the purge. */
export const EXTENDED_REPLAY_GRACE_DAYS = 30;

const DAY = 86_400_000;

export interface ReplayRetentionFields {
  retentionReplayDays: number;
  retentionReplayExtendedDays: number | null;
  /** When the module was first seen missing (null while it is available). */
  retentionReplayExtendedLostAt?: Date | null;
}

/** True when the project has an extended duration that goes beyond its base one. */
export function hasExtendedReplay(p: ReplayRetentionFields): boolean {
  return p.retentionReplayExtendedDays !== null && p.retentionReplayExtendedDays > p.retentionReplayDays;
}

/**
 * The replay duration that applies: the extended one while the module is available, and for 30 days after it was first seen missing
 * (`retentionReplayExtendedLostAt`, which the caller sets when it first sees the loss); then the base one. Never shorter than the base one.
 */
export function effectiveReplayDays(p: ReplayRetentionFields, moduleAvailable: boolean, now = new Date()): number {
  if (!hasExtendedReplay(p)) return p.retentionReplayDays;
  if (moduleAvailable) return p.retentionReplayExtendedDays!;
  const lost = p.retentionReplayExtendedLostAt ?? now; // not recorded yet: the loss is seen right now
  return now.getTime() < lost.getTime() + EXTENDED_REPLAY_GRACE_DAYS * DAY ? p.retentionReplayExtendedDays! : p.retentionReplayDays;
}
