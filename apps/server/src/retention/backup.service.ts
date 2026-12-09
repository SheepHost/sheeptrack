import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { S3Service, S3Store } from '../core/s3.service.js';
import { runLocked } from '../core/lock.js';

export const BACKUP_PREFIX = 'backups/';
const DAY = 86_400_000;

/** Connection settings by environment variable so the password never shows in the process list. */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  return {
    ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), ...(u.searchParams.get('sslmode') ? { PGSSLMODE: u.searchParams.get('sslmode')! } : {}),
  };
}

/**
 * NFR-10: daily pg_dump (custom format, compressed) uploaded to S3 `backups/`, kept `backupRetentionDays` days.
 * Dumps with the read-only backup role (DATABASE_BACKUP_URL: sheeptrack_backup, bypasses RLS, cannot write). When it is not set it falls back to
 * the owner connection (DATABASE_MIGRATE_URL), kept for existing installs: the app role is subject to RLS and would dump nothing.
 * shortcut: the dump is buffered in memory before upload; move to multipart streaming when the database outgrows RAM.
 */
@Injectable()
export class BackupService {
  private readonly log = new Logger('Backup');
  /** The dumps' own bucket when BACKUP_S3_BUCKET is set, otherwise the live one. */
  private readonly store: S3Store;
  private warned = false;

  constructor(live: S3Service) {
    this.store = config.backupS3 ? new S3Store(config.backupS3) : live;
  }

  @Cron('15 4 * * *')
  tick() {
    return runLocked(this.log, 'backup', async () => { await this.run(); });
  }

  async run(now = new Date()): Promise<{ key: string; bytes: number; pruned: number } | null> {
    const url = config.databaseBackupUrl ?? config.databaseMigrateUrl;
    if (!url) {
      this.log.warn('DATABASE_BACKUP_URL (or DATABASE_MIGRATE_URL) is not set: backup skipped');
      return null;
    }
    if (!config.backupS3 && !this.warned) {
      this.warned = true;
      this.log.warn(`dumps are stored in the live bucket "${this.store.bucket}" under ${BACKUP_PREFIX}; set BACKUP_S3_BUCKET (and its own keys) to keep them apart`);
    }
    const dump = await this.dump(url);
    const key = `${BACKUP_PREFIX}sheeptrack-${now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}.dump`;
    await this.store.put(key, dump, 'application/octet-stream');
    const pruned = await this.prune(now);
    this.log.log(`backup ${key} (${dump.length} bytes), ${pruned} old backup(s) removed`);
    return { key, bytes: dump.length, pruned };
  }

  private dump(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const p = spawn('pg_dump', ['--format=custom', '--compress=9', '--no-owner'], { env: pgEnv(url), stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let err = '';
      p.stdout.on('data', (c: Buffer) => out.push(c));
      p.stderr.on('data', (c: Buffer) => { err += c; });
      p.on('error', (e) => reject(new Error(`pg_dump could not start (is it installed in the image?): ${e.message}`)));
      p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`pg_dump exited with ${code}: ${err.slice(0, 500)}`))));
    });
  }

  async prune(now = new Date()): Promise<number> {
    const old: string[] = [];
    for await (const o of this.store.list(BACKUP_PREFIX)) if (now.getTime() - o.lastModified.getTime() > config.backupRetentionDays * DAY) old.push(o.key);
    await this.store.deleteKeys(old);
    return old.length;
  }
}
