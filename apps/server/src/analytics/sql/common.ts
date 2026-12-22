import { hasUnstorableText } from '../../core/text.js';
import { localDay, shiftDays, startOfDay } from '../../core/timezone.js';
import { Prisma } from '../../generated/prisma/client.js';

export const { sql, join, empty, raw } = Prisma;
export type Sql = Prisma.Sql;

/** A query spec the caller got wrong (formula, steps, cursor): the API answers 400, not 500. */
export class QueryError extends Error {}

/** Tenant of a query. tz is the project timezone: day/week buckets are computed in it. */
export interface Scope { orgId: string; projectId: string; tz: string }

export const UNITS = ['hour', 'day', 'week'] as const;
export type Unit = (typeof UNITS)[number];
export const PROP_OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'in', 'set', 'not_set'] as const;
export type PropOp = (typeof PROP_OPS)[number];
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
/** Runs fn in its own tenant transaction (own connection): forks run concurrently, month-sized scans are CPU bound. */
export type Fork = <T>(fn: (run: Run) => Promise<T>) => Promise<T>;

/** Unified identity (FR-ADV-01): an anonymous id merged by $identify counts as the identified person. */
export const UID = sql`COALESCE(il.distinct_id, e.distinct_id)`;
export const FROM_EVENTS = sql`events e LEFT JOIN identity_links il ON il.project_id = e.project_id AND il.anonymous_id = e.distinct_id`;
/** pageview_facts (page / screen views, properties already extracted): same alias and unified identity as FROM_EVENTS. */
export const FROM_FACTS = sql`pageview_facts e LEFT JOIN identity_links il ON il.project_id = e.project_id AND il.anonymous_id = e.distinct_id`;
/** The facts table cannot answer arbitrary property filters; everything else (period, environment, app version, cohorts) it can. */
export const factsApply = (f: Filters): boolean => !f.properties?.length;

export const unitSql = (u: Unit): Sql => raw(UNITS.includes(u) ? `'${u}'` : `'day'`);

/** Local (project timezone) bucket start of an event timestamp, as `timestamp without time zone`. */
export const bucketSql = (u: Unit, tz: string): Sql => sql`date_trunc(${unitSql(u)}, e.ts AT TIME ZONE ${tz}::text)`;
export const BUCKET_FMT = 'YYYY-MM-DD"T"HH24:MI:SS';

/**
 * Distinct users per bucket without hashing every (bucket, user) pair: when the period has at most MASK_BITS buckets, a user's activity is one
 * bigint (bit i = active in bucket i, combined with bit_or, which workers can pre-aggregate), counted per bit afterwards.
 */
export const MASK_BITS = 62;
/** Index of an event's bucket in the period's bucket list (`first` = label of bucket 0, local time). Integer arithmetic on dates only: this runs once per event. */
export const bucketIndexSql = (u: Unit, tz: string, first: string): Sql => {
  const local = sql`(e.ts AT TIME ZONE ${tz}::text)`;
  switch (u) {
    case 'week': return sql`((date_trunc('week', ${local})::date - ${first}::date) / 7)`;
    case 'hour': return sql`((${local}::date - ${first}::date) * 24 + extract(hour FROM ${local})::int - extract(hour FROM ${first}::timestamp)::int)`;
    default: return sql`(${local}::date - ${first}::date)`;
  }
};

/** Numeric value of an event property (null when absent or not a number). */
export const numericProp = (key: string): Sql =>
  sql`(CASE WHEN jsonb_typeof(e.props -> ${key}::text) = 'number' THEN (e.props ->> ${key}::text)::numeric END)`;

/** Longest operand of a property filter (a value, or one item of `in`), and most items of `in`. */
export const MAX_PROP_VALUE = 1000;
export const MAX_PROP_IN = 100;

/**
 * Why `f` cannot be evaluated, or null when it can. Every operator but set / not_set needs an operand: without one `String(undefined)`
 * would filter on the text "undefined". Comparisons need a finite number (a numeric string is read as one, like the SQL does with
 * `Number(v)`); `in` takes a list (or one value) of scalars.
 */
export function propFilterError(f: { op: string; value?: unknown }): string | null {
  const v = f.value;
  const scalar = (x: unknown) => (typeof x === 'string' && x.length <= MAX_PROP_VALUE) || typeof x === 'number' && Number.isFinite(x) || typeof x === 'boolean';
  switch (f.op) {
    case 'set': case 'not_set': return null;
    case 'gt': case 'gte': case 'lt': case 'lte':
      return (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v)) ? null : `${f.op} needs a finite number`;
    case 'in':
      return Array.isArray(v) ? (v.length > 0 && v.length <= MAX_PROP_IN && v.every(scalar) ? null : `in needs 1 to ${MAX_PROP_IN} strings, numbers or booleans`) : scalar(v) ? null : 'in needs a list of values';
    default:
      return scalar(v) ? null : `${f.op} needs a string, number or boolean value`;
  }
}

export function propFilterSql(f: PropFilter): Sql {
  // A NUL (or a lone surrogate) in the key or the operand is refused by PostgreSQL: the caller's mistake (400), not a 500.
  if (hasUnstorableText(f.key) || hasUnstorableText(f.value)) throw new QueryError('Property filter contains a NUL character or an unpaired surrogate');
  const bad = propFilterError(f);
  if (bad) throw new QueryError(`Invalid property filter on "${f.key}": ${bad}`);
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

/** WHERE conditions common to every event query. Needs FROM_EVENTS (cohorts use the unified id); `facts`: FROM_FACTS instead (no property filters). */
export function whereSql(s: Scope, f: Filters, extra: Sql[] = [], facts = false): Sql {
  const c: Sql[] = [sql`e.project_id = ${s.projectId}::uuid`, sql`e.ts >= ${f.from.toISOString()}::timestamptz`, sql`e.ts < ${f.to.toISOString()}::timestamptz`];
  if (f.environment) c.push(sql`e.environment = ${f.environment}::text`);
  if (f.appVersion) c.push(facts ? sql`e.app_version = ${f.appVersion}::text` : sql`e.props ->> 'app_version' = ${f.appVersion}::text`);
  if (facts && f.properties?.length) throw new Error('pageview_facts cannot filter on arbitrary properties');
  for (const p of f.properties ?? []) c.push(propFilterSql(p));
  // Only cohorts of this project: an id of another project's cohort (same organization, so RLS allows it) matches nobody.
  const members = (ids: string[]) => sql`SELECT m.distinct_id FROM cohort_members m JOIN cohorts co ON co.id = m.cohort_id AND co.project_id = ${s.projectId}::uuid WHERE m.cohort_id = ANY(${ids}::uuid[])`;
  if (f.cohortIds?.length) c.push(sql`${UID} IN (${members(f.cohortIds)})`);
  if (f.excludeCohortIds?.length) c.push(sql`${UID} NOT IN (${members(f.excludeCohortIds)})`);
  return and([...c, ...extra]);
}

/**
 * The period to compare with. A period of days (a day or more, from a midnight of the project's zone) moves back by the calendar days it
 * touches, so both start at midnight, and one still running is compared up to the same time of day. Any other moves back by its own length.
 * Same rule as `previousBounds` in the dashboard.
 */
export function previousPeriod(f: Filters, tz: string): Filters {
  const len = f.to.getTime() - f.from.getTime();
  if (len >= 23 * 3600_000 && startOfDay(f.from, tz).getTime() === f.from.getTime()) { // 23 h: the day the clocks go forward
    const days = (Date.parse(localDay(new Date(f.to.getTime() - 1), tz)) - Date.parse(localDay(f.from, tz))) / 86400_000 + 1;
    return { ...f, from: shiftDays(f.from, -days, tz), to: shiftDays(f.to, -days, tz) };
  }
  return { ...f, from: new Date(f.from.getTime() - len), to: new Date(f.from.getTime()) };
}

/** "/products/*" → anchored regex; "*" = one path segment, "**" = anything. */
export function globToRegex(glob: string): string {
  const esc = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('**', '\u0000').replaceAll('*', '[^/]+').replace(/\u0000/g, '.*');
  return `^${esc}$`;
}

/** Path part of an URL: no origin, query or fragment ('https://a/b?c#d' → '/b'). st_url_path (migration) = plain string functions: a regex per row is too slow on millions of events. */
export const pathSql = (u: Sql): Sql => sql`st_url_path(${u})`;

/** Lower-case host of an URL ('https://A.b:8080/c' → 'a.b'), null when absent. */
export const hostSql = (u: Sql): Sql => sql`st_url_host(${u})`;

/**
 * Steers a statement toward hash joins / hash aggregates. The planner cannot estimate the number of groups of an expression such as the
 * unified id, and falls back to sorting and merge-joining a million rows; hashing them is several times faster.
 * Sorts the statement really needs (window functions, ORDER BY) still happen: this only makes the alternatives look expensive.
 */
export const preferHash = (run: Run) => run(sql`SELECT set_config('enable_sort', 'off', true), set_config('enable_mergejoin', 'off', true)`);

/**
 * For statements that join per-user CTEs (funnel stages, exposures and conversions). The planner guesses that such a CTE returns one row
 * and picks a nested loop, which reads, or computes again, the other side for each user: the time grows with the square of the users.
 * Every join of these statements has an equality to hash on.
 */
export const avoidNestedLoops = (run: Run) => run(sql`SELECT set_config('enable_nestloop', 'off', true)`);

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
