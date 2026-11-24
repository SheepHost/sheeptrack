import { Logger } from '@nestjs/common';
import pg from 'pg';
import { config } from '../config.js';

/**
 * Runs `fn` only if no other instance holds the advisory lock `name`. The lock is session-level, so it lives on a
 * dedicated connection (the Prisma pool could hand back a different one). Returns false when another instance is running.
 */
export async function withAdvisoryLock(name: string, fn: () => Promise<void>): Promise<boolean> {
  const client = new pg.Client({ connectionString: config.databaseUrl });
  // An idle dedicated connection can be dropped (DB failover, idle_session_timeout): without a listener, pg's 'error' event would crash the process.
  client.on('error', (err) => Logger.error(`advisory lock "${name}": connection lost (${err.message})`, undefined, 'withAdvisoryLock'));
  await client.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [`sheeptrack.${name}`]);
    if (!rows[0].ok) return false;
    try {
      await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [`sheeptrack.${name}`]);
    }
    return true;
  } finally {
    await client.end();
  }
}

/** Runs a scheduled task under its lock; errors are logged, never thrown (a cron tick must not crash the app). */
export async function runLocked(log: Logger, name: string, fn: () => Promise<void>): Promise<void> {
  try {
    if (!(await withAdvisoryLock(name, fn))) log.log(`${name}: another instance holds the lock, skipping`);
  } catch (err) {
    log.error(`${name} failed: ${(err as Error).message}`);
  }
}
