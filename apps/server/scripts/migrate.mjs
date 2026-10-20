// Startup migrations: `prisma migrate deploy` (Prisma takes a pg advisory lock, so concurrent replicas wait),
// then sync the app role password with DATABASE_URL so the secret only lives in the environment.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('..', import.meta.url));
const migrateUrl = process.env.DATABASE_MIGRATE_URL;
if (!migrateUrl) throw new Error('DATABASE_MIGRATE_URL is required to run migrations');

execFileSync(process.execPath, [fileURLToPath(import.meta.resolve('prisma/build/index.js')), 'migrate', 'deploy'], { cwd: root, stdio: 'inherit' });

const app = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
if (app && decodeURIComponent(app.username) === 'sheeptrack_app' && app.password) {
  const client = new pg.Client({ connectionString: migrateUrl });
  await client.connect();
  try {
    const pwd = decodeURIComponent(app.password).replaceAll("'", "''");
    await client.query(`ALTER ROLE sheeptrack_app WITH LOGIN PASSWORD '${pwd}'`);
  } finally {
    await client.end();
  }
}
