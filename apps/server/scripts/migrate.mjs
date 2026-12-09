// Startup migrations: `prisma migrate deploy` (Prisma takes a pg advisory lock, so concurrent replicas wait),
// then sync the passwords of the runtime roles with DATABASE_URL and DATABASE_BACKUP_URL so the secrets only live in the environment.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('..', import.meta.url));
const migrateUrl = process.env.DATABASE_MIGRATE_URL;
if (!migrateUrl) throw new Error('DATABASE_MIGRATE_URL is required to run migrations');

execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('prisma/build/index.js')), 'migrate', 'deploy'], { cwd: root, stdio: 'inherit' });

/** Credentials of a runtime role from its connection URL, or null when the URL is unset or names another role. */
function roleCredentials(url, role) {
  if (!url) return null;
  const u = new URL(url);
  if (decodeURIComponent(u.username) !== role || !u.password) return null;
  return decodeURIComponent(u.password);
}

if (process.env.DATABASE_BACKUP_URL && roleCredentials(process.env.DATABASE_BACKUP_URL, 'sheeptrack_backup') === null) {
  throw new Error('DATABASE_BACKUP_URL must use the role sheeptrack_backup with a password');
}
const appPwd = roleCredentials(process.env.DATABASE_URL, 'sheeptrack_app');
const backupPwd = roleCredentials(process.env.DATABASE_BACKUP_URL, 'sheeptrack_backup');
if (appPwd !== null || backupPwd !== null) {
  const client = new pg.Client({ connectionString: migrateUrl });
  await client.connect();
  try {
    if (appPwd !== null) await client.query(`ALTER ROLE sheeptrack_app WITH LOGIN PASSWORD ${client.escapeLiteral(appPwd)}`);
    if (backupPwd !== null) {
      // Backup role: logs in, reads every table (including tenant tables, hence BYPASSRLS), writes nothing.
      // BYPASSRLS can only be granted by a superuser; the dev and production compose files connect as one.
      const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'sheeptrack_backup'")).rowCount > 0;
      await client.query(`${exists ? 'ALTER' : 'CREATE'} ROLE sheeptrack_backup WITH LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${client.escapeLiteral(backupPwd)}`);
      await client.query('GRANT pg_read_all_data TO sheeptrack_backup');
    }
  } finally {
    await client.end();
  }
}
