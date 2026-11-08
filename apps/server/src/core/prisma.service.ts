import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { Prisma } from '../generated/prisma/client.js';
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
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl, max: config.databasePoolMax }) });
  }

  /** Runs fn in a transaction where RLS sees only orgId's rows (set_config is local to the transaction). */
  withOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>, options?: { timeout?: number }): Promise<T> {
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      return fn(tx);
    }, { maxWait: 5000, timeout: options?.timeout ?? 10000 });
  }

  /** withOrg() for the organization of the current request (TenantContext). */
  tenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.withOrg(TenantContext.orgId(), fn);
  }

  async onApplicationShutdown() { // after UsageService.onModuleDestroy flushed its counters
    await this.$disconnect();
  }
}
