// Pure helpers of the S3 export: key layout, day arithmetic and the file line format. No I/O, so they are unit-tested directly.

const DAY_MS = 86_400_000;
/** A day is exported this long after it ended, so events still being flushed by the ingestion buffer have landed. */
export const GRACE_MS = 10 * 60_000;
/** Days written per run: a long backlog (a paused export, a backfill) is finished by the following runs. */
export const MAX_DAYS_PER_RUN = 31;
export const MAX_PREFIX_LENGTH = 200;

/** 'YYYY-MM-DD' (UTC) of a date. */
export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

/** The day string moved by `n` days (UTC, no daylight saving). */
export const addDays = (day: string, n: number): string => utcDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));

/** Start of the UTC day as an ISO timestamp. */
export const dayStart = (day: string): string => `${day}T00:00:00.000Z`;

/**
 * Days still to export: from the day after the cursor (or the start day) to the last day that ended at least GRACE_MS ago, oldest first.
 * Never more than `max`; the cursor moves forward only, so a day is never listed twice.
 */
export function pendingDays(startDate: string, cursorDate: string | null, now: Date, max = MAX_DAYS_PER_RUN): string[] {
  const first = cursorDate ? addDays(cursorDate, 1) : startDate;
  const lastClosed = addDays(utcDay(new Date(now.getTime() - GRACE_MS)), -1); // yesterday, as seen GRACE_MS ago
  const out: string[] = [];
  for (let d = first; d <= lastClosed && out.length < max; d = addDays(d, 1)) out.push(d);
  return out;
}

/** '' or a key prefix ending with '/': no leading slash, no empty or dot segments, no control characters. */
export function normalizePrefix(raw: string | undefined | null): string {
  const p = (raw ?? '').trim();
  if (!p) return '';
  if (p.length > MAX_PREFIX_LENGTH) throw new Error(`Prefix is longer than ${MAX_PREFIX_LENGTH} characters`);
  if (/[\x00-\x1f\x7f\\]/.test(p)) throw new Error('Prefix contains a forbidden character');
  const segments = p.split('/').filter((s) => s !== '');
  if (segments.some((s) => s === '.' || s === '..')) throw new Error('Prefix must not contain . or .. segments');
  return segments.length ? `${segments.join('/')}/` : '';
}

/** True when both point at the same store: same endpoint (null = Amazon S3), region and bucket. */
export const sameStore = (a: { endpoint: string | null; region: string; bucket: string }, b: { endpoint: string | null; region: string; bucket: string }): boolean =>
  (a.endpoint ?? null) === (b.endpoint ?? null) && a.region === b.region && a.bucket === b.bucket;

export const eventsKey = (prefix: string, day: string) => `${prefix}events/dt=${day}/events.ndjson.gz`;
export const sessionsKey = (prefix: string, day: string) => `${prefix}sessions/dt=${day}/sessions.ndjson.gz`;
export const erasureKey = (prefix: string, at: Date, id: string) => `${prefix}erasures/${at.toISOString().replace(/[:.]/g, '-')}-${id}.json`;
export const connectionTestKey = (prefix: string) => `${prefix}.sheeptrack-connection-test`;

export interface EventRow {
  project_id: string; id: string; ts_iso: string; received_iso: string; name: string; distinct_id: string; session_id: string | null; environment: string; props: unknown;
}
export interface SessionRow {
  project_id: string; id: string; distinct_id: string; environment: string; started_iso: string; ended_iso: string; duration_ms: number; entry_url: string | null;
  platform: string | null; os: string | null; app_version: string | null; country: string | null; error_count: number; has_replay: boolean; bytes: string;
  rage_clicks: number; dead_clicks: number; error_clicks: number; frustration_score: number;
}

/** One NDJSON line (with its newline). Timestamps keep the database's microseconds. */
export const eventLine = (r: EventRow): string => `${JSON.stringify({
  project_id: r.project_id, id: r.id, ts: r.ts_iso, received_at: r.received_iso, name: r.name, distinct_id: r.distinct_id,
  session_id: r.session_id, environment: r.environment, props: r.props,
})}\n`;

export const sessionLine = (r: SessionRow): string => `${JSON.stringify({
  project_id: r.project_id, id: r.id, distinct_id: r.distinct_id, environment: r.environment, started_at: r.started_iso, ended_at: r.ended_iso,
  duration_ms: r.duration_ms, entry_url: r.entry_url, platform: r.platform, os: r.os, app_version: r.app_version, country: r.country,
  error_count: r.error_count, has_replay: r.has_replay, bytes: r.bytes, rage_clicks: r.rage_clicks, dead_clicks: r.dead_clicks,
  error_clicks: r.error_clicks, frustration_score: r.frustration_score,
})}\n`;
