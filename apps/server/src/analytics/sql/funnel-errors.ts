import { avoidNestedLoops, hostSql, num, sql, type Run, type Scope } from './common.js';
import { droppedCtes, type FunnelSpec } from './funnel.js';
import { ownHosts } from './revenue.js';

/** Dropped people whose session is read, the latest first. Each costs one walk of the (project, session_id, ts) index, so the time has a bound. */
export const EXAMINED_MAX = 2000;
const TOP = 3;

export interface DropErrors {
  /** People who dropped at the step, as in the list of dropped users. */
  total: number;
  /** Those looked at: all of them, or the EXAMINED_MAX latest. Every figure below counts people among these. */
  examined: number;
  /** Looked at, but their last event carries no session: nothing can be known of what they met. */
  withoutSession: number;
  /** People with at least one of the three below in the session where they stopped. */
  affected: number;
  errors: number; failedRequests: number; rageClicks: number;
  /** `issueId` is null when the error group no longer exists. Errors marked as ignored are left out everywhere. */
  topErrors: { issueId: string | null; title: string; users: number }[];
  /** `host` is null for the site's own hosts; `status` 0 = no answer. Empty for a role that does not see personal data: a path may hold a name. */
  topRequests: { method: string; host: string | null; path: string; status: number; users: number }[];
}

/** What the people who dropped at `step` met in the session of their last funnel event: errors, failed requests, rage clicks. */
export async function funnelDropErrors(run: Run, s: Scope, q: FunnelSpec, step: number, requests: boolean): Promise<DropErrors> {
  const ctes = droppedCtes(s, q, step);
  await avoidNestedLoops(run);
  const status = sql`e.props ->> 'status'`;
  const rows = await run<{ kind: string; key: string[] | null; users: number; total: number; examined: number; no_session: number; affected: number }>(sql`
    ${ctes},
    pick AS MATERIALIZED (SELECT uid, session_id, ts FROM last ORDER BY ts DESC, uid LIMIT ${EXAMINED_MAX}::int),
    met AS MATERIALIZED (
      SELECT p.uid, m.kind, m.key FROM pick p CROSS JOIN LATERAL (
        SELECT DISTINCT e.name AS kind, CASE e.name
          WHEN '$error' THEN ARRAY[e.props ->> 'fingerprint', left(e.props ->> 'type', 200)]
          WHEN '$network' THEN ARRAY[COALESCE(left(e.props ->> 'method', 16), 'GET'), ${hostSql(sql`e.props ->> 'url'`)}, left(st_url_path(COALESCE(e.props ->> 'url', '')), 300), ${status}] END AS key
        FROM events e
        WHERE e.project_id = ${s.projectId}::uuid AND e.session_id = p.session_id AND e.ts BETWEEN p.ts - interval '1 day' AND p.ts + interval '1 day'
          AND e.name IN ('$error', '$network', '$rageclick') AND (e.name <> '$network' OR ${status} ~ '^(0|[4-9][0-9]{2})$')
          AND (e.name <> '$error' OR COALESCE(e.props ->> 'fingerprint', '') <> ALL(ARRAY(SELECT i.fingerprint FROM issues i WHERE i.project_id = ${s.projectId}::uuid AND i.status = 'ignored')))
      ) m WHERE p.session_id IS NOT NULL),
    ranked AS (
      SELECT kind, key, count(DISTINCT uid)::int AS users, row_number() OVER (PARTITION BY kind ORDER BY count(DISTINCT uid) DESC, key) AS n
      FROM (SELECT uid, kind, CASE WHEN kind = '$error' THEN key[1:1] ELSE key END AS key FROM met WHERE key IS NOT NULL AND (kind <> '$error' OR key[1] IS NOT NULL)) k GROUP BY kind, key)
    SELECT 'all' AS kind, NULL::text[] AS key, 0 AS users, (SELECT count(*)::int FROM last) AS total, (SELECT count(*)::int FROM pick) AS examined,
      (SELECT count(*)::int FROM pick WHERE session_id IS NULL) AS no_session, (SELECT count(DISTINCT uid)::int FROM met) AS affected
    UNION ALL SELECT 'kind', ARRAY[kind], count(DISTINCT uid)::int, 0, 0, 0, 0 FROM met GROUP BY kind
    UNION ALL SELECT r.kind, CASE WHEN r.kind = '$error' THEN ARRAY[i.id::text, COALESCE(i.title, (SELECT min(t.key[2]) FROM met t WHERE t.kind = '$error' AND t.key[1] = r.key[1]), 'Error')] ELSE r.key END, r.users, 0, 0, 0, 0
      FROM (SELECT * FROM ranked WHERE n <= ${TOP}::int) r LEFT JOIN issues i ON r.kind = '$error' AND i.project_id = ${s.projectId}::uuid AND i.fingerprint = r.key[1]
    ORDER BY users DESC, key`);
  const all = rows.find((r) => r.kind === 'all'), of = (name: string) => num(rows.find((r) => r.kind === 'kind' && r.key?.[0] === name)?.users);
  const failed = requests ? rows.filter((r) => r.kind === '$network') : [];
  const own = failed.length ? await ownHosts(run, s, q.filters) : [];
  return {
    total: num(all?.total), examined: num(all?.examined), withoutSession: num(all?.no_session), affected: num(all?.affected),
    errors: of('$error'), failedRequests: of('$network'), rageClicks: of('$rageclick'),
    topErrors: rows.filter((r) => r.kind === '$error').map((r) => ({ issueId: r.key![0], title: r.key![1], users: num(r.users) })),
    topRequests: failed.map((r) => ({ method: r.key![0], host: r.key![1] && !own.includes(r.key![1]) ? r.key![1] : null, path: r.key![2], status: num(r.key![3]), users: num(r.users) })),
  };
}
