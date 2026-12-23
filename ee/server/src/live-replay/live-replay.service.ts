import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@sheeptrack/server/generated/prisma/client.js';
import { instantOf } from '@sheeptrack/server/core/iso.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { liveEnabledSql, liveSql } from '@sheeptrack/server/replay/live.js';
import { toSession, type SessionDbRow } from '@sheeptrack/server/replay/replay.service.js';

/**
 * Rows are stamped with the start of the transaction that stores them, so one can appear with a time earlier than the previous answer:
 * every answer re-reads this much before `since`, and the caller drops what it already has (events by id, chunks by seq).
 */
export const OVERLAP_SECONDS = 15;
/** Window of a first call (without `since`): the page has just loaded the session, this only bridges the time that took. */
export const FIRST_WINDOW_SECONDS = 120;
/** Most events in one answer. Past it, `overflow` tells the caller to load the session again instead. */
export const MAX_EVENTS = 1000;

type Ev = { id: string; ts: Date; name: string; distinct_id: string; props: unknown };

@Injectable()
export class LiveReplayService {
  constructor(private readonly prisma: PrismaService) {}

  /** What a visit received since `since` (`asOf` of the previous answer). Stateless: any server instance can answer any call. */
  async updates(orgId: string, projectId: string, sessionId: string, since?: string) {
    return this.prisma.withOrg(orgId, async (tx) => {
      const [s] = await tx.$queryRaw<(SessionDbRow & { as_of: Date; enabled: boolean; last_chunk: Date | null })[]>`
        SELECT s.*, now() AS as_of, ${liveEnabledSql} AS enabled, ${liveSql} AS live,
               (SELECT max(c.created_at) FROM replay_chunks c WHERE c.project_id = s.project_id AND c.session_id = s.id) AS last_chunk
        FROM sessions s WHERE s.project_id = ${projectId}::uuid AND s.id = ${sessionId}`;
      if (!s) throw new NotFoundException('Session not found');
      const base = {
        enabled: s.enabled, live: s.live === true, asOf: s.as_of,
        /** ms since the last chunk arrived: the visitor does nothing, hid the tab or left. */
        silentMs: s.last_chunk ? Math.max(0, s.as_of.getTime() - s.last_chunk.getTime()) : null,
        session: toSession(s),
      };
      // Switched off in the project settings: the visit is a plain replay, nothing more is handed out here.
      if (!s.enabled) return { ...base, chunks: [], events: [], overflow: false };
      const from = since ? Prisma.sql`${instantOf(since, 'since')}::timestamptz - ${OVERLAP_SECONDS}::int * interval '1 second'` : Prisma.sql`now() - ${FIRST_WINDOW_SECONDS}::int * interval '1 second'`;
      const chunks = await tx.$queryRaw<{ seq: number; kind: string; bytes: number; first_ts: Date; last_ts: Date; has_full_snapshot: boolean }[]>`
        SELECT seq, kind, bytes, first_ts, last_ts, has_full_snapshot FROM replay_chunks
        WHERE project_id = ${projectId}::uuid AND session_id = ${sessionId} AND created_at > ${from} ORDER BY seq`;
      // Same time range as the session detail: it keeps the read inside the partitions of the visit.
      const events = await tx.$queryRaw<Ev[]>`
        SELECT id, ts, name, distinct_id, props FROM events
        WHERE project_id = ${projectId}::uuid AND session_id = ${sessionId}
          AND ts BETWEEN ${s.started_at}::timestamptz - interval '10 minutes' AND ${s.ended_at}::timestamptz + interval '10 minutes'
          AND received_at > ${from}
        ORDER BY ts, id LIMIT ${MAX_EVENTS + 1}`;
      const overflow = events.length > MAX_EVENTS;
      return {
        ...base,
        chunks: chunks.map((c) => ({ seq: c.seq, kind: c.kind, bytes: c.bytes, firstTs: c.first_ts, lastTs: c.last_ts, hasFullSnapshot: c.has_full_snapshot })),
        events: overflow ? [] : events.map((e) => ({ id: e.id, ts: e.ts, name: e.name, distinctId: e.distinct_id, props: e.props })),
        overflow,
      };
    });
  }
}
