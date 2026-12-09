import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../core/prisma.service.js';

/**
 * A table read page by page for one organization. The paged table is aliased `_r` in `from` (which may join others); every identifier here is a
 * constant of the code or a column name read from the catalog, never user input.
 */
export interface KeysetSpec {
  /** The paged table, for the type of the cursor. */
  table: string;
  /** FROM clause body, e.g. `events _r`. */
  from: Prisma.Sql;
  /** Unique, ordered columns of `_r` (the primary key, or a prefix of it when the where clause fixes the rest). */
  key: readonly string[];
  /** Expression of the JSON text of one row. */
  select: Prisma.Sql;
  /** Conditions besides the organization (AND-ed). */
  where?: Prisma.Sql;
  /** Optional WITH clause (the statement starts with it). */
  with?: Prisma.Sql;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * JSON text of the rows, `batch` at a time, at most `limit` in all, by keyset pagination: every page is its own short transaction, so no
 * connection or snapshot is held while the consumer is slow (an upload, a client download). The price is that the pages are not one snapshot:
 * a row written while the export runs may or may not be in it. Nothing is read twice or skipped, since the pages follow a unique key.
 */
export async function* keysetPages(prisma: Pick<PrismaService, 'withOrg'>, orgId: string, spec: KeysetSpec, batch: number, limit = Infinity): AsyncGenerator<string[]> {
  for (const id of [spec.table, ...spec.key]) if (!IDENT.test(id)) throw new Error(`unsafe identifier ${id}`);
  const cols = spec.key.map((k) => Prisma.raw(`_r.${k}`));
  const order = Prisma.join(cols, ', ');
  const object = Prisma.join(spec.key.map((k) => Prisma.sql`${k}::text, _r.${Prisma.raw(k)}`), ', ');
  const table = Prisma.raw(spec.table);
  let after: string | null = null;
  let sent = 0;
  while (sent < limit) {
    const n = Math.min(batch, limit - sent);
    const cursor = after === null ? Prisma.empty : Prisma.sql`AND (${order}) > (SELECT ${Prisma.join(spec.key.map((k) => Prisma.raw(`_c.${k}`)), ', ')} FROM jsonb_populate_record(NULL::${table}, ${after}::jsonb) _c)`;
    const rows: { r: string; k: string }[] = await prisma.withOrg(orgId, (tx) => tx.$queryRaw(Prisma.sql`
      ${spec.with ?? Prisma.empty}
      SELECT ${spec.select} AS r, json_build_object(${object})::text AS k FROM ${spec.from}
      WHERE _r.organization_id = ${orgId}::uuid ${spec.where ? Prisma.sql`AND (${spec.where})` : Prisma.empty} ${cursor}
      ORDER BY ${order} LIMIT ${n}::int`));
    if (!rows.length) return;
    sent += rows.length;
    yield rows.map((x) => x.r);
    if (rows.length < n) return;
    after = rows[rows.length - 1].k;
  }
}
