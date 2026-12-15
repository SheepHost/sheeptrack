// Startup migrations: `prisma migrate deploy` (Prisma takes a pg advisory lock, so concurrent replicas wait), then the runtime roles.
// Role attributes, role memberships and database-level privileges are not in the migrations' reach after a restore (a dump does not
// carry them) and could have been changed by hand, so they are checked and re-applied at every start. Passwords are synced with
// DATABASE_URL and DATABASE_BACKUP_URL so the secrets only live in the environment.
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

const client = new pg.Client({ connectionString: migrateUrl });
await client.connect();
try {
  await client.query('BEGIN');
  // Replicas starting together would otherwise race on the same catalog rows ("tuple concurrently updated").
  await client.query("SELECT pg_advisory_xact_lock(hashtext('sheeptrack.migrate.roles'))");
  const db = client.escapeIdentifier((await client.query('SELECT current_database() AS db')).rows[0].db);

  /**
   * A runtime role must not be able to step out of its grants: no superuser, role or database creation, replication, no membership of
   * another role (it would inherit that role's rights, the table owner's included), and it owns nothing (an owner is not subject to RLS
   * and can change its own grants). Attributes and memberships are taken away; an owned object needs a person to decide, so it stops here.
   */
  async function confine(role, { bypassRls }) {
    const ident = client.escapeIdentifier(role);
    const [r] = (await client.query('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname = $1', [role])).rows;
    if (r.rolsuper || r.rolcreatedb || r.rolcreaterole || r.rolreplication || r.rolbypassrls !== bypassRls) {
      // Changing SUPERUSER, REPLICATION or BYPASSRLS needs a superuser: a migration role without it fails here, which is the right outcome.
      await client.query(`ALTER ROLE ${ident} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION ${bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS'}`);
    }
    const memberships = `SELECT g.rolname, gr.rolname AS grantor FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
      JOIN pg_roles u ON u.oid = m.member JOIN pg_roles gr ON gr.oid = m.grantor WHERE u.rolname = $1`;
    // GRANTED BY the original grantor: a plain REVOKE only takes back the grants made by the current role (PostgreSQL 16+).
    for (const m of (await client.query(memberships, [role])).rows) {
      await client.query(`REVOKE ${client.escapeIdentifier(m.rolname)} FROM ${ident} GRANTED BY ${client.escapeIdentifier(m.grantor)}`);
    }
    const left = (await client.query(memberships, [role])).rows;
    if (left.length) throw new Error(`${role} is still a member of ${left.map((m) => m.rolname).join(', ')}: revoke it by hand, then restart.`);
    const owned = (await client.query(`
      SELECT 'table ' || c.oid::regclass::text AS obj FROM pg_class c WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = $1)
      UNION ALL SELECT 'function ' || p.oid::regprocedure::text FROM pg_proc p WHERE p.proowner = (SELECT oid FROM pg_roles WHERE rolname = $1)
      UNION ALL SELECT 'schema ' || n.nspname FROM pg_namespace n WHERE n.nspowner = (SELECT oid FROM pg_roles WHERE rolname = $1)
      UNION ALL SELECT 'type ' || t.oid::regtype::text FROM pg_type t WHERE t.typowner = (SELECT oid FROM pg_roles WHERE rolname = $1) AND t.typrelid = 0
      UNION ALL SELECT 'database ' || d.datname FROM pg_database d WHERE d.datdba = (SELECT oid FROM pg_roles WHERE rolname = $1)
      ORDER BY 1 LIMIT 20`, [role])).rows;
    if (owned.length) {
      throw new Error(`${role} owns ${owned.map((o) => o.obj).join(', ')}: a runtime role must own nothing (it would not be subject to row-level security). `
        + `Give these objects to the migration role (ALTER ... OWNER TO), then restart.`);
    }
  }

  // App role: created by the first migration; recreated here when a dump was restored into a server that does not have it.
  if ((await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'sheeptrack_app'")).rowCount === 0) await client.query('CREATE ROLE sheeptrack_app LOGIN');
  await confine('sheeptrack_app', { bypassRls: false });
  if (appPwd !== null) await client.query(`ALTER ROLE sheeptrack_app WITH LOGIN PASSWORD ${client.escapeLiteral(appPwd)}`);
  // Database level (not in a dump without --create): no temporary objects for anyone (they would be looked up before the schema, see
  // 20261215000000_db_grants_hardening), no schema creation. CONNECT stays open to every role: other roles reach no table without a grant.
  await client.query(`REVOKE TEMPORARY, CREATE ON DATABASE ${db} FROM PUBLIC, sheeptrack_app`);
  await client.query(`GRANT CONNECT ON DATABASE ${db} TO sheeptrack_app`);

  if (backupPwd !== null) {
    // Backup role: logs in, reads every table of this database (tenant tables included, hence BYPASSRLS), writes nothing, runs no function.
    // BYPASSRLS can only be granted by a superuser; the dev and production compose files connect as one. Its reads are granted table by
    // table in this database only: pg_read_all_data would also open every other database of the server.
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'sheeptrack_backup'")).rowCount > 0;
    await client.query(`${exists ? 'ALTER' : 'CREATE'} ROLE sheeptrack_backup WITH LOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${client.escapeLiteral(backupPwd)}`);
    await confine('sheeptrack_backup', { bypassRls: true }); // drops the pg_read_all_data membership of earlier versions
    await client.query(`REVOKE TEMPORARY, CREATE ON DATABASE ${db} FROM sheeptrack_backup`);
    await client.query(`GRANT CONNECT ON DATABASE ${db} TO sheeptrack_backup`);
    await client.query('GRANT USAGE ON SCHEMA public TO sheeptrack_backup');
    await client.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sheeptrack_backup');
    await client.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO sheeptrack_backup');
    await client.query('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sheeptrack_backup');
    // Tables of later migrations and the monthly event partitions (created by ensure_event_partitions, which runs as this same owner).
    await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO sheeptrack_backup');
    await client.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO sheeptrack_backup');
  }
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  throw err;
} finally {
  await client.end();
}
