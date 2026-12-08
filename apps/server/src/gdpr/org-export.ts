import type { Tx } from '../core/prisma.service.js';

/** Rows fetched from the database (and held in memory) at a time. */
export const EXPORT_BATCH = 500;
export const MAX_EXPORT_EVENTS = 1_000_000;

/** Tenant tables exported as raw rows (names are constants, never user input); `events` always comes last. */
export const TABLES = [
  'persons', 'sessions', 'replay_chunks', 'issues', 'sourcemaps', 'dashboards', 'feature_flags', 'feature_flag_history', 'experiments',
  'cohorts', 'cohort_members', 'identity_links', 'heatmap_aggregates', 'annotations', 'consent_configs', 'consent_logs', 'org_usage', 'project_usage', 'audit_log',
  // Per-user and per-session data added since: AI summaries of end-user sessions, who viewed/commented what, playlists, invitees' e-mails, access rules.
  'replay_ai_summaries', 'session_views', 'session_comments', 'session_playlists', 'session_playlist_items', 'invitations', 'project_members', 'org_domains', 'support_access_grants',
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

/**
 * Rows of the organization's tables through server-side cursors of the transaction (RLS applies): the database hands them over EXPORT_BATCH at
 * a time, the result is never materialised. The transaction must stay open while the stream is consumed.
 */
export function txExportSource(tx: Tx, orgId: string, blobs: ExportSource['blobs']): ExportSource {
  let cursors = 0;
  return {
    blobs,
    async *rows(table, limit) {
      if (!(TABLES as readonly string[]).includes(table)) throw new Error(`unknown export table ${table}`);
      const cursor = `export_${cursors++}`;
      const order = table === 'events' ? ' ORDER BY ts' : '';
      const cap = limit ? ` LIMIT ${Math.trunc(limit)}` : '';
      await tx.$executeRawUnsafe(`DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT row_to_json(_r)::text AS r FROM ${table} _r WHERE organization_id = $1::uuid${order}${cap}`, orgId);
      try {
        for (;;) {
          const rows = await tx.$queryRawUnsafe<{ r: string }[]>(`FETCH FORWARD ${EXPORT_BATCH} FROM ${cursor}`);
          if (!rows.length) return;
          yield rows.map((x) => x.r);
        }
      } finally {
        await tx.$executeRawUnsafe(`CLOSE ${cursor}`).catch(() => undefined);
      }
    },
  };
}
