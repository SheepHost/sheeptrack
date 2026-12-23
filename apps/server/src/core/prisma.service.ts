import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { config } from '../config.js';
import { TenantContext } from './tenant-context.js';

export type Tx = Prisma.TransactionClient;

/**
 * Connects as the non-owner app role: tenant tables are protected by RLS and return nothing unless the
 * transaction carries app.org_id. Always go through withOrg()/tenant() for tenant data.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor() {
    super({
      adapter: new PrismaPg({ connectionString: config.databaseUrl, max: config.databasePoolMax }),
      // Same limits as withOrg() for the transactions that carry no organization (sign-up, invitations...): Prisma's own defaults
      // (2 s to get a connection, 5 s to finish) turn a short stall of a busy server into a failed sign-up.
      transactionOptions: { maxWait: 5000, timeout: 10000 },
    });
  }

  /**
   * Runs fn in a transaction where RLS sees only orgId's rows (set_config is local to the transaction).
   * `statementTimeoutMs`: PostgreSQL cancels any statement of the transaction that runs longer (without it, only the transaction timeout
   * applies and the statement keeps running on the server after Prisma gave up).
   */
  withOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>, options?: { timeout?: number; statementTimeoutMs?: number }): Promise<T> {
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      if (options?.statementTimeoutMs) await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(Math.floor(options.statementTimeoutMs))}, true)`;
      return fn(tx);
    }, { maxWait: 5000, timeout: options?.timeout ?? 10000 });
  }

  /**
   * DELETE FROM table WHERE where, `batch` rows per transaction: one huge DELETE outlives any transaction timeout and rolls back every time.
   * Rows are picked by their primary key `key` (a ctid alone is not unique across the partitions of events). Returns the rows deleted.
   */
  async deleteBatched(orgId: string, table: 'events' | 'sessions' | 'audit_log', key: string, where: Prisma.Sql, batch = 50_000): Promise<number> {
    const t = Prisma.raw(table), k = Prisma.raw(key);
    for (let total = 0; ;) {
      const n = await this.withOrg(orgId, (tx) => tx.$executeRaw(Prisma.sql`DELETE FROM ${t} WHERE (${k}) IN (SELECT ${k} FROM ${t} WHERE ${where} LIMIT ${batch}::int)`), { timeout: 300_000 });
      total += n;
      if (n < batch) return total;
    }
  }

  /** withOrg() for the organization of the current request (TenantContext). */
  tenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.withOrg(TenantContext.orgId(), fn);
  }

  async onApplicationShutdown() { // after UsageService.onModuleDestroy flushed its counters
    await this.$disconnect();
  }
}
