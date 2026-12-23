import { Prisma } from '../generated/prisma/client.js';

/**
 * A visit is live while its recording keeps arriving: the SDKs send a chunk about every 5 s as long as something happens on screen, and
 * nothing at all when the visitor is idle, has left or hid the tab (they look the same from here). Judged on the server's clock
 * (`replay_chunks.created_at`), never on the visitor's.
 */
export const LIVE_WINDOW_SECONDS = 120;
/** After a chunk was refused for good (quota, consent withdrawn, replay switched off) nothing more is coming: the visit stops being live sooner. */
export const LIVE_REFUSED_SECONDS = 20;

/** `settings.replay.live` of the project of session `s`: on unless it was switched off. Read by the dashboard's routes only, never served to visitors. */
export const liveEnabledSql = Prisma.sql`NOT EXISTS (SELECT 1 FROM projects lp WHERE lp.id = s.project_id AND lp.settings #> '{replay,live}' = 'false'::jsonb)`;

/** Is session `s` live? (index `replay_chunks (project_id, created_at)`: only the chunks of the last two minutes are read) */
export const liveSql = Prisma.sql`(${liveEnabledSql} AND EXISTS (SELECT 1 FROM replay_chunks lc
      WHERE lc.project_id = s.project_id AND lc.session_id = s.id AND lc.created_at > now() - ${LIVE_WINDOW_SECONDS}::int * interval '1 second'
        AND (s.replay_refused IS NULL OR s.replay_refused NOT IN ('quota', 'no_consent', 'disabled')
             OR lc.created_at > now() - ${LIVE_REFUSED_SECONDS}::int * interval '1 second')))`;
