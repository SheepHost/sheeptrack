/** Longest replay retention a project can set without the `extended_replay` module. */
export const BASE_REPLAY_MAX_DAYS = 90;
/** Bounds of the extended duration (paid module `extended_replay`): strictly beyond the base maximum, up to two years. */
export const EXTENDED_REPLAY_MIN_DAYS = BASE_REPLAY_MAX_DAYS + 1;
export const EXTENDED_REPLAY_MAX_DAYS = 730;

export interface ReplayRetentionFields { retentionReplayDays: number; retentionReplayExtendedDays: number | null }

/** The replay duration that applies: the extended one only when the module is available, never shorter than the base one. */
export function effectiveReplayDays(p: ReplayRetentionFields, moduleAvailable: boolean): number {
  const ext = p.retentionReplayExtendedDays;
  return moduleAvailable && ext !== null && ext > p.retentionReplayDays ? ext : p.retentionReplayDays;
}
