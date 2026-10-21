import type { PrismaService } from '../core/prisma.service.js';

/**
 * Runs fn only if no other replica holds the named advisory lock (scheduled jobs, one runner at a time).
 * The lock is transaction-scoped, so it is released even if the process dies.
 */
export async function withAdvisoryLock(prisma: PrismaService, name: string, fn: () => Promise<void>): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`sheeptrack.${name}`})) AS ok`;
    if (!ok) return false;
    await fn();
    return true;
  }, { timeout: 30 * 60_000, maxWait: 5000 });
}
