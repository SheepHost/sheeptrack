// Who an error affects: people and pages over a period, counted from the $error events on the unified id (measured, docs/perf.md).
import { pathSql, sql, type Sql } from '../analytics/sql/common.js';
import type { Tx } from '../core/prisma.service.js';

export interface ImpactPeriod { from?: string; to?: string; version?: string }
export interface IssuePage { path: string; people: number; occurrences: number }
export interface IssueImpact { people: number; occurrences: number; pages: IssuePage[]; pageCount: number }

export const NO_IMPACT: IssueImpact = { people: 0, occurrences: 0, pages: [], pageCount: 0 };

/** The $error events of the project in the period, on the version asked (the release if sent, else the app version, as ingestion records it). */
export function errorWhere(projectId: string, q: ImpactPeriod, fingerprints?: string[]): Sql {
  return sql`e.project_id = ${projectId}::uuid AND e.name = '$error'
    ${fingerprints ? sql`AND e.props ->> 'fingerprint' = ANY(${fingerprints}::text[])` : sql``}
    ${q.from ? sql`AND e.ts >= ${new Date(q.from).toISOString()}::timestamptz` : sql``}
    ${q.to ? sql`AND e.ts < ${new Date(q.to).toISOString()}::timestamptz` : sql``}
    ${q.version ? sql`AND left(COALESCE(NULLIF(e.props ->> 'release', ''), e.props ->> 'app_version'), 100) = ${q.version}` : sql``}`;
}

/** Counted by the id the event was sent with first (hashed, in parallel), then mapped to the unified id: far fewer rows to join. */
const unified = (projectId: string): Sql => sql`LEFT JOIN identity_links il ON il.project_id = ${projectId}::uuid AND il.anonymous_id = r.did`;

/** The planner cannot estimate the number of unified ids and would sort every occurrence: hash instead, and never loop over identity_links.
 * A plan that still needs a sort then carries a huge penalty cost, which would set off JIT: over a second of compilation for a query of a few milliseconds. */
const plan = (tx: Tx) => tx.$executeRaw`SELECT set_config('jit', 'off', true), set_config('enable_sort', 'off', true), set_config('enable_mergejoin', 'off', true), set_config('enable_nestloop', 'off', true)`;

/** People and occurrences per fingerprint. Without `fingerprints`, every error of the period (needed to sort the list by people). */
export async function countPeople(tx: Tx, projectId: string, q: ImpactPeriod, fingerprints?: string[]): Promise<Map<string, { people: number; occurrences: number }>> {
  await plan(tx);
  const rows = await tx.$queryRaw<{ fp: string; people: number; occurrences: number }[]>(sql`
    WITH r AS (
      SELECT e.props ->> 'fingerprint' AS fp, e.distinct_id AS did, count(*) AS n FROM events e
      WHERE ${errorWhere(projectId, q, fingerprints)} GROUP BY 1, 2),
    u AS (SELECT r.fp, COALESCE(il.distinct_id, r.did) AS uid, sum(r.n) AS n FROM r ${unified(projectId)} GROUP BY 1, 2)
    SELECT fp, count(*)::int AS people, sum(n)::int AS occurrences FROM u GROUP BY fp`);
  return new Map(rows.map((r) => [r.fp, { people: r.people, occurrences: r.occurrences }]));
}

/** Per fingerprint, the `top` pages (or app screens) where it happens, the ones reaching the most people first, and how many there are. */
export async function topPages(tx: Tx, projectId: string, q: ImpactPeriod, fingerprints: string[], top: number): Promise<Map<string, { pages: IssuePage[]; pageCount: number }>> {
  await plan(tx);
  const rows = await tx.$queryRaw<{ fp: string; path: string; people: number; occurrences: number; page_count: number }[]>(sql`
    WITH r AS (
      SELECT e.props ->> 'fingerprint' AS fp, split_part(split_part(e.props ->> 'url', '#', 1), '?', 1) AS url,
             CASE WHEN COALESCE(e.props ->> 'url', '') = '' THEN e.props ->> 'screen' END AS screen, e.distinct_id AS did, count(*) AS n
      FROM events e WHERE ${errorWhere(projectId, q, fingerprints)} GROUP BY 1, 2, 3, 4),
    -- the path is worked out once per distinct address, not once per occurrence
    k AS MATERIALIZED (SELECT url, ${pathSql(sql`url`)} AS path FROM (SELECT DISTINCT url FROM r WHERE url <> '') x),
    u AS (SELECT r.fp, left(COALESCE(k.path, r.screen), 300) AS path, COALESCE(il.distinct_id, r.did) AS uid, sum(r.n) AS n
          FROM r LEFT JOIN k ON k.url = r.url ${unified(projectId)} WHERE COALESCE(k.path, r.screen) <> '' GROUP BY 1, 2, 3),
    p AS (SELECT fp, path, count(*)::int AS people, sum(n)::int AS occurrences FROM u GROUP BY 1, 2),
    ranked AS (SELECT p.*, row_number() OVER (PARTITION BY fp ORDER BY people DESC, occurrences DESC, path) AS pos, (count(*) OVER (PARTITION BY fp))::int AS page_count FROM p)
    SELECT fp, path, people, occurrences, page_count FROM ranked WHERE pos <= ${top}::int ORDER BY fp, pos`);
  const out = new Map<string, { pages: IssuePage[]; pageCount: number }>();
  for (const r of rows) {
    const cur = out.get(r.fp) ?? { pages: [], pageCount: r.page_count };
    cur.pages.push({ path: r.path, people: r.people, occurrences: r.occurrences });
    out.set(r.fp, cur);
  }
  return out;
}
