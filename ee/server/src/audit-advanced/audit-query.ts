import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@sheeptrack/server/generated/prisma/client.js';

export const DEFAULT_PAGE = 100;
export const MAX_PAGE = 500;
/** Rows read per database transaction while an export streams. */
export const EXPORT_PAGE = 1000;

export interface AuditFilters {
  actor?: string; action?: string; target?: string; q?: string; from?: Date; to?: Date;
}

export interface AuditRow { id: string; actor: string; action: string; target: string | null; metadata: unknown; ts: Date; ts_raw: string }

/** LIKE pattern for a literal: backslash is the escape character, so it, % and _ lose their meaning. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
export function parseDate(name: string, v: string | undefined): Date | undefined {
  if (v === undefined || v === '') return undefined;
  const d = ISO.test(v) ? new Date(v) : null;
  if (!d || Number.isNaN(+d)) throw new BadRequestException(`${name} must be an ISO 8601 date`);
  return d;
}

/** WHERE conditions (without the organization and the cursor). `from` is inclusive, `to` exclusive. */
export function filterSql(f: AuditFilters): Prisma.Sql[] {
  const c: Prisma.Sql[] = [];
  if (f.actor) c.push(Prisma.sql`actor = ${f.actor}`);
  if (f.action) c.push(f.action.endsWith('*') ? Prisma.sql`action LIKE ${likeEscape(f.action.slice(0, -1)) + '%'}` : Prisma.sql`action = ${f.action}`);
  if (f.target) c.push(Prisma.sql`target = ${f.target}`);
  if (f.q) c.push(Prisma.sql`target ILIKE ${'%' + likeEscape(f.q) + '%'}`);
  if (f.from) c.push(Prisma.sql`ts >= ${f.from}`);
  if (f.to) c.push(Prisma.sql`ts < ${f.to}`);
  return c;
}

const TS_RAW = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface Cursor { ts: string; id: string }
/** Keyset cursor on (ts, id), with the timestamp as the database printed it: a JS Date would cut the microseconds and repeat rows. */
export const encodeCursor = (r: Pick<AuditRow, 'ts_raw' | 'id'>) => Buffer.from(`${r.ts_raw}|${r.id}`).toString('base64url');
export function decodeCursor(v: string | undefined): Cursor | undefined {
  if (!v) return undefined;
  const [ts, id, ...rest] = Buffer.from(v, 'base64url').toString('utf8').split('|');
  if (rest.length || !ts || !id || !TS_RAW.test(ts) || !UUID.test(id)) throw new BadRequestException('cursor is not valid');
  return { ts, id };
}

/** One page, newest first. Run it inside `prisma.withOrg`. */
export function pageSql(orgId: string, f: AuditFilters, cursor: Cursor | undefined, limit: number): Prisma.Sql {
  const where = [Prisma.sql`organization_id = ${orgId}::uuid`, ...filterSql(f)];
  if (cursor) where.push(Prisma.sql`(ts, id) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`);
  return Prisma.sql`SELECT id::text AS id, actor, action, target, metadata, ts, ts::text AS ts_raw FROM audit_log WHERE ${Prisma.join(where, ' AND ')} ORDER BY ts DESC, audit_log.id DESC LIMIT ${limit}::int`;
}

export const view = (r: AuditRow) => ({ id: r.id, actor: r.actor, action: r.action, target: r.target, metadata: r.metadata, ts: r.ts });

/** A spreadsheet runs a cell that starts with these as a formula; actor and target names come from users. */
const FORMULA = /^[=+\-@\t\r]/;
export function csvCell(v: string | null): string {
  if (v === null || v === '') return '';
  const s = FORMULA.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const CSV_HEADER = 'id,ts,actor,action,target,metadata\r\n';
export const csvLine = (r: AuditRow) => [r.id, r.ts.toISOString(), r.actor, r.action, r.target, JSON.stringify(r.metadata ?? {})].map(csvCell).join(',') + '\r\n';
export const ndjsonLine = (r: AuditRow) => JSON.stringify(view(r)) + '\n';
