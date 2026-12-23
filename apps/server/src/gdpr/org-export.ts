import { Prisma } from '../generated/prisma/client.js';
import { config } from '../config.js';
import type { PrismaService, Tx } from '../core/prisma.service.js';
import { keysetPages } from './keyset.js';

/** Rows fetched from the database (and held in memory) at a time. */
export const EXPORT_BATCH = 500;
export const MAX_EXPORT_EVENTS = 1_000_000;

/** Tenant tables exported as raw rows (names are constants, never user input); `events` always comes last. */
export const TABLES = [
  'persons', 'sessions', 'replay_chunks', 'issues', 'sourcemaps', 'dashboards', 'feature_flags', 'feature_flag_history', 'experiments',
  'cohorts', 'cohort_members', 'identity_links', 'heatmap_aggregates', 'annotations', 'consent_configs', 'consent_logs', 'org_usage', 'project_usage', 'audit_log',
  // Per-user and per-session data added since: AI summaries of end-user sessions, who viewed/commented what, playlists, invitees' e-mails, access rules.
  'replay_ai_summaries', 'session_views', 'session_comments', 'session_playlists', 'session_playlist_items', 'invitations', 'project_members', 'org_domains', 'support_access_grants',
  // Credit points: what was bought, used, refunded or granted.
  'credit_purchases', 'credit_ledger', 'credit_charges',
  // Scheduled reports: who gets them, people outside the organization included (their e-mails).
  'report_schedules', 'report_recipients', 'report_external_recipients',
  // Data processing agreement: who accepted which version, with the exact text.
  'dpa_acceptances',
  'events',
] as const;

export interface ExportSource {
  /** JSON text of the rows of `table`, at most EXPORT_BATCH per batch, at most `limit` rows in all. */
  rows(table: string, limit?: number): AsyncIterable<string[]>;
  blobs(): AsyncIterable<{ key: string; size: number }>;
}
export interface ExportStats { tables: Record<string, number>; blobs: number; eventsTruncated: boolean }

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x));

/**
 * The export archive as JSON text, produced lazily: `head` (small, already in memory) then every table and the blob list batch by batch,
 * so memory stays at one batch whatever the volume. Same document as JSON.stringify({ ...head, tables, eventsTruncated, blobs }).
 * `stats` is filled in as the stream is consumed.
 */
export async function* archiveChunks(head: Record<string, unknown>, src: ExportSource, stats: ExportStats): AsyncGenerator<string> {
  yield `${json(head).slice(0, -1)},"tables":{`;
  for (const [i, name] of TABLES.entries()) {
    const cap = name === 'events' ? MAX_EXPORT_EVENTS : Infinity;
    let n = 0;
    yield `${i ? ',' : ''}${json(name)}:[`;
    for await (const batch of src.rows(name, cap === Infinity ? undefined : cap + 1)) {
      const keep = batch.slice(0, cap - n);
      if (keep.length < batch.length) stats.eventsTruncated = true; // one row past the cap exists
      if (keep.length) yield (n ? ',' : '') + keep.join(',');
      n += keep.length;
    }
    yield ']';
    stats.tables[name] = n;
  }
  yield `},"eventsTruncated":${stats.eventsTruncated},"blobs":[`;
  let first = true;
  for await (const b of src.blobs()) {
    yield (first ? '' : ',') + json({ key: b.key, size: b.size });
    first = false;
    stats.blobs++;
  }
  yield ']}';
}

const DAY = 86_400_000;

/** Per project, the dates before which the retention jobs delete (retention.service.ts): what the export must not contain either. */
export interface ProjectCutoffs { project_id: string; events: string; sessions: string; replay: string; heatmap: string; consent: string }

/**
 * Cutoffs the daily retention job would apply to each project at `now`, same rules as RetentionService: events and heatmap days by
 * `retentionEventsDays`, replay by `retentionReplayDays`, a session row until both are over, consent receipts by the longest of
 * CONSENT_LOG_RETENTION_DAYS and the validity of the project's banners (180 days where a config does not say).
 */
export async function exportCutoffs(
  tx: Tx, projects: { id: string; retentionEventsDays: number; retentionReplayDays: number }[], now: Date,
): Promise<ProjectCutoffs[]> {
  const validity = await tx.$queryRaw<{ project_id: string; days: number }[]>`
    SELECT project_id, COALESCE(max(CASE WHEN settings ->> 'validity_days' ~ '^[0-9]{1,5}$' THEN (settings ->> 'validity_days')::numeric ELSE 180 END), 0)::float8 AS days
    FROM consent_configs GROUP BY project_id`;
  const days = new Map(validity.map((v) => [v.project_id, Number(v.days)]));
  const before = (d: number) => new Date(now.getTime() - d * DAY);
  return projects.map((p) => ({
    project_id: p.id,
    events: before(p.retentionEventsDays).toISOString(),
    sessions: before(Math.max(p.retentionEventsDays, p.retentionReplayDays)).toISOString(),
    replay: before(p.retentionReplayDays).toISOString(),
    heatmap: before(p.retentionEventsDays).toISOString().slice(0, 10),
    consent: before(Math.max(config.consentLogRetentionDays, days.get(p.id) ?? 0)).toISOString(),
  }));
}

const alive = (sessionsAlive: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM sessions s WHERE s.project_id = _r.project_id AND s.id = _r.session_id AND ${sessionsAlive})`;
/** Rows that are still inside their retention, per table. The others are not in the export: they are only waiting for the next run of the job. */
const WITHIN_RETENTION: Record<string, Prisma.Sql> = {
  events: Prisma.sql`_r.ts >= c.events`,
  sessions: Prisma.sql`_r.ended_at >= c.sessions`,
  // A session's chunks stay while any of them is inside the retention (a session is purged whole).
  replay_chunks: Prisma.sql`EXISTS (SELECT 1 FROM replay_chunks f WHERE f.project_id = _r.project_id AND f.session_id = _r.session_id AND f.created_at >= c.replay)`,
  heatmap_aggregates: Prisma.sql`_r.day >= c.heatmap::date`,
  consent_logs: Prisma.sql`_r.ts >= c.consent`,
  // Deleted with their session.
  replay_ai_summaries: alive(Prisma.sql`s.ended_at >= c.sessions`),
  session_views: alive(Prisma.sql`s.ended_at >= c.sessions`),
  session_comments: alive(Prisma.sql`s.ended_at >= c.sessions`),
  session_playlist_items: alive(Prisma.sql`s.ended_at >= c.sessions`),
};

/**
 * Rows of the organization's tables, EXPORT_BATCH at a time, each page in its own short transaction (RLS applies): nothing is held open
 * while the archive is compressed and uploaded, so a long export is not cut by a transaction timeout. Pages follow the primary key.
 * Rows past their project's retention are left out.
 */
export function dbExportSource(prisma: PrismaService, orgId: string, cutoffs: ProjectCutoffs[], blobs: ExportSource['blobs']): ExportSource {
  const projectIds = cutoffs.map((c) => c.project_id);
  const keys = new Map<string, string[]>();
  const primaryKey = async (table: string) => {
    let k = keys.get(table);
    if (!k) {
      const rows = await prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ attname: string }[]>`
        SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = ${table}::text::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`);
      k = rows.map((r) => r.attname);
      if (!k.length) throw new Error(`export table ${table} has no primary key`);
      keys.set(table, k);
    }
    return k;
  };
  return {
    blobs,
    async *rows(table, limit) {
      if (!(TABLES as readonly string[]).includes(table)) throw new Error(`unknown export table ${table}`);
      const key = await primaryKey(table);
      const raw = Prisma.raw(table);
      const retention = WITHIN_RETENTION[table];
      yield* keysetPages(prisma, orgId, {
        table, key,
        with: retention ? Prisma.sql`WITH cut AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(cutoffs)}::jsonb) AS c(project_id uuid, events timestamptz, sessions timestamptz, replay timestamptz, heatmap text, consent timestamptz))` : undefined,
        from: retention ? Prisma.sql`${raw} _r JOIN cut c ON c.project_id = _r.project_id` : Prisma.sql`${raw} _r`,
        select: Prisma.sql`row_to_json(_r)::text`,
        where: retention ? Prisma.sql`_r.project_id = ANY(${projectIds}::uuid[]) AND ${retention}` : undefined,
      }, EXPORT_BATCH, limit);
    },
  };
}
