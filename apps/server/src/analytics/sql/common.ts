import { Prisma } from '../../generated/prisma/client.js';

export const { sql, join, empty, raw } = Prisma;
export type Sql = Prisma.Sql;

/** Tenant of a query. tz is the project timezone: day/week buckets are computed in it. */
export interface Scope { orgId: string; projectId: string; tz: string }

export type Unit = 'hour' | 'day' | 'week';
export type PropOp = 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'set' | 'not_set';
export interface PropFilter { key: string; op: PropOp; value?: unknown }

/** Global filters shared by every query (period, environment, app version, property filters, cohorts). */
export interface Filters {
  from: Date;
  to: Date;
  environment?: string;
  appVersion?: string;
  properties?: PropFilter[];
  /** Keep users who are in at least one of these cohorts. */
  cohortIds?: string[];
  /** Drop users who are in any of these cohorts. */
  excludeCohortIds?: string[];
}

/** Runs one parameterized statement inside the tenant transaction (RLS) of the scope. */
export type Run = <T = Record<string, unknown>>(q: Sql) => Promise<T[]>;

/** Unified identity (FR-ADV-01): an anonymous id merged by $identify counts as the identified person. */
export const UID = sql`COALESCE(il.distinct_id, e.distinct_id)`;
export const FROM_EVENTS = sql`events e LEFT JOIN identity_links il ON il.project_id = e.project_id AND il.anonymous_id = e.distinct_id`;

const UNITS: readonly Unit[] = ['hour', 'day', 'week'];
export const unitSql = (u: Unit): Sql => raw(UNITS.includes(u) ? `'${u}'` : `'day'`);

/** Local (project timezone) bucket start of an event timestamp, as `timestamp without time zone`. */
export const bucketSql = (u: Unit, tz: string): Sql => sql`date_trunc(${unitSql(u)}, e.ts AT TIME ZONE ${tz}::text)`;
export const BUCKET_FMT = 'YYYY-MM-DD"T"HH24:MI:SS';

/** Numeric value of an event property (null when absent or not a number). */
export const numericProp = (key: string): Sql =>
  sql`(CASE WHEN jsonb_typeof(e.props -> ${key}::text) = 'number' THEN (e.props ->> ${key}::text)::numeric END)`;

export function propFilterSql(f: PropFilter): Sql {
  const t = sql`(e.props ->> ${f.key}::text)`;
  const v = f.value;
  switch (f.op) {
    case 'eq': return sql`${t} = ${String(v)}::text`;
    case 'neq': return sql`${t} IS DISTINCT FROM ${String(v)}::text`;
    case 'contains': return sql`strpos(lower(${t}), lower(${String(v)}::text)) > 0`;
    case 'in': return sql`${t} = ANY(${(Array.isArray(v) ? v : [v]).map(String)}::text[])`;
    case 'set': return sql`${t} IS NOT NULL`;
    case 'not_set': return sql`${t} IS NULL`;
    case 'gt': return sql`${numericProp(f.key)} > ${Number(v)}::numeric`;
    case 'gte': return sql`${numericProp(f.key)} >= ${Number(v)}::numeric`;
    case 'lt': return sql`${numericProp(f.key)} < ${Number(v)}::numeric`;
    case 'lte': return sql`${numericProp(f.key)} <= ${Number(v)}::numeric`;
    default: throw new Error(`Unknown operator ${String(f.op)}`);
  }
}

export const and = (parts: Sql[]): Sql => (parts.length ? join(parts, ' AND ') : sql`true`);

/** WHERE conditions common to every event query. Needs FROM_EVENTS (cohorts use the unified id). */
export function whereSql(s: Scope, f: Filters, extra: Sql[] = []): Sql {
  const c: Sql[] = [sql`e.project_id = ${s.projectId}::uuid`, sql`e.ts >= ${f.from.toISOString()}::timestamptz`, sql`e.ts < ${f.to.toISOString()}::timestamptz`];
  if (f.environment) c.push(sql`e.environment = ${f.environment}::text`);
  if (f.appVersion) c.push(sql`e.props ->> 'app_version' = ${f.appVersion}::text`);
  for (const p of f.properties ?? []) c.push(propFilterSql(p));
  if (f.cohortIds?.length) c.push(sql`${UID} IN (SELECT m.distinct_id FROM cohort_members m WHERE m.cohort_id = ANY(${f.cohortIds}::uuid[]))`);
  if (f.excludeCohortIds?.length) c.push(sql`${UID} NOT IN (SELECT m.distinct_id FROM cohort_members m WHERE m.cohort_id = ANY(${f.excludeCohortIds}::uuid[]))`);
  return and([...c, ...extra]);
}

/** Same period shifted back by its own length (comparison with the previous period). */
export function previousPeriod(f: Filters): Filters {
  const len = f.to.getTime() - f.from.getTime();
  return { ...f, from: new Date(f.from.getTime() - len), to: new Date(f.from.getTime()) };
}

/** "/products/*" → anchored regex; "*" = one path segment, "**" = anything. */
export function globToRegex(glob: string): string {
  const esc = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]+').replace(/\u0000/g, '.*');
  return `^${esc}$`;
}

/** Path part of an URL: no origin, query or fragment ('https://a/b?c#d' → '/b'). Plain string functions: a regex per row is too slow on millions of events. */
export const pathSql = (u: Sql): Sql =>
  sql`COALESCE(NULLIF(split_part(split_part(CASE WHEN strpos(${u}, '://') = 0 THEN ${u} WHEN strpos(substr(${u}, strpos(${u}, '://') + 3), '/') = 0 THEN '/'
        ELSE substr(substr(${u}, strpos(${u}, '://') + 3), strpos(substr(${u}, strpos(${u}, '://') + 3), '/')) END, '#', 1), '?', 1), ''), '/')`;

/** Lower-case host of an URL ('https://A.b:8080/c' → 'a.b'), null when absent. */
export const hostSql = (u: Sql): Sql =>
  sql`CASE WHEN strpos(${u}, '://') > 0 THEN NULLIF(lower(split_part(split_part(split_part(split_part(substr(${u}, strpos(${u}, '://') + 3), '/', 1), '?', 1), '#', 1), ':', 1)), '') END`;

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
