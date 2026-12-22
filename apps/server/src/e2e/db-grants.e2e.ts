// Database grants of the runtime roles (least privilege): what the app role (DATABASE_URL) and the backup role (DATABASE_BACKUP_URL) may do,
// read from the catalog so that a table or a function added later is covered, and live attempts that must fail.
// Migrations and scripts/migrate.mjs are already applied by `pnpm test:e2e`.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';

const run = promisify(execFile);
const serverDir = fileURLToPath(new URL('../../', import.meta.url));
const backupUrl = process.env.DATABASE_BACKUP_URL;

let owner: pg.Client;
let app: pg.Client;
let db: string;

async function connect(url: string | undefined): Promise<pg.Client> {
  assert.ok(url, 'connection URL is set');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
}

/** The statement must fail with this SQLSTATE (42501: insufficient privilege). */
async function refused(c: pg.Client, sql: string, code = '42501'): Promise<void> {
  await assert.rejects(c.query(sql), (e: { code?: string; message: string }) => {
    assert.equal(e.code, code, `${sql} -> ${e.code} ${e.message}`);
    return true;
  }, `${sql} must fail`);
}

function migrate() {
  return run(process.execPath, ['scripts/migrate.mjs'], { cwd: serverDir, env: process.env, timeout: 120_000 });
}

/** SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER of a role on every table of the schema, as 'arwdDxt' letters. */
async function tablePrivileges(role: string): Promise<Record<string, string>> {
  const rows = (await owner.query<{ name: string; privs: string }>(`
    SELECT c.relname AS name, concat_ws('',
      CASE WHEN has_table_privilege($1, c.oid, 'SELECT') THEN 'r' END, CASE WHEN has_table_privilege($1, c.oid, 'INSERT') THEN 'a' END,
      CASE WHEN has_table_privilege($1, c.oid, 'UPDATE') THEN 'w' END, CASE WHEN has_table_privilege($1, c.oid, 'DELETE') THEN 'd' END,
      CASE WHEN has_table_privilege($1, c.oid, 'TRUNCATE') THEN 'D' END, CASE WHEN has_table_privilege($1, c.oid, 'REFERENCES') THEN 'x' END,
      CASE WHEN has_table_privilege($1, c.oid, 'TRIGGER') THEN 't' END) AS privs
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f') ORDER BY 1`, [role])).rows;
  return Object.fromEntries(rows.map((r) => [r.name, r.privs]));
}

before(async () => {
  owner = await connect(process.env.DATABASE_MIGRATE_URL);
  app = await connect(process.env.DATABASE_URL);
  db = (await owner.query('SELECT current_database() AS db')).rows[0].db;
});

after(async () => {
  await app?.end();
  await owner?.end();
});

test('runtime roles: no superuser, role or database creation, replication, membership or owned object', async () => {
  const roles = (await owner.query(`
    SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
           (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships,
           (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) + (SELECT count(*)::int FROM pg_proc p WHERE p.proowner = r.oid)
             + (SELECT count(*)::int FROM pg_namespace n WHERE n.nspowner = r.oid) AS owned
    FROM pg_roles r WHERE r.rolname IN ('sheeptrack_app', 'sheeptrack_backup') ORDER BY 1`)).rows;
  const expected = [{ rolname: 'sheeptrack_app', rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, memberships: 0, owned: 0 }];
  // The backup role exists when DATABASE_BACKUP_URL is set (CI sets it). It bypasses RLS on purpose: it dumps every organization.
  if (backupUrl) expected.push({ rolname: 'sheeptrack_backup', rolsuper: false, rolbypassrls: true, rolcreatedb: false, rolcreaterole: false, rolreplication: false, memberships: 0, owned: 0 });
  assert.deepEqual(roles.filter((r) => backupUrl || r.rolname === 'sheeptrack_app'), expected);
});

test('database and schema: the app role connects and uses the schema, nobody else creates anything there', async () => {
  const [d] = (await owner.query(`
    SELECT has_database_privilege('sheeptrack_app', $1, 'CONNECT') AS connect, has_database_privilege('sheeptrack_app', $1, 'TEMPORARY') AS temp,
           has_database_privilege('sheeptrack_app', $1, 'CREATE') AS create,
           (SELECT coalesce(array_agg(a.privilege_type ORDER BY a.privilege_type), '{}') FROM pg_database x,
              aclexplode(coalesce(x.datacl, acldefault('d', x.datdba))) a WHERE x.datname = $1 AND a.grantee = 0) AS "publicPrivs",
           has_schema_privilege('sheeptrack_app', 'public', 'USAGE') AS usage, has_schema_privilege('sheeptrack_app', 'public', 'CREATE') AS "schemaCreate",
           (SELECT coalesce(array_agg(a.privilege_type), '{}') FROM pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
              WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE') AS "publicSchemaCreate"`, [db])).rows;
  assert.deepEqual(d, { connect: true, temp: false, create: false, publicPrivs: ['CONNECT'], usage: true, schemaCreate: false, publicSchemaCreate: [] });
});

/** Journals the app appends to and never edits; DELETE stays for the retention purges (not for the operator journal). */
const APPEND_ONLY: Record<string, string> = { audit_log: 'rad', consent_logs: 'rad', feature_flag_history: 'rad', operator_audit_log: 'ra', credit_ledger: 'ra', dpa_acceptances: 'ra' };

test('tables: the app role reads and writes rows, never truncates, never reaches partitions or the migration journal', async () => {
  const privs = await tablePrivileges('sheeptrack_app');
  const partitions = new Set((await owner.query<{ name: string }>(`SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relispartition`)).rows.map((r) => r.name));
  assert.ok(partitions.size >= 2, 'event partitions exist');
  assert.ok(Object.keys(privs).length >= 50, `only ${Object.keys(privs).length} tables found`);
  const expected = Object.fromEntries(Object.keys(privs).map((t) => [t, partitions.has(t) || t === '_prisma_migrations' ? '' : APPEND_ONLY[t] ?? 'rawd']));
  assert.deepEqual(privs, expected);
  const seqs = (await owner.query(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
    AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('sheeptrack_app', c.oid, 'UPDATE') ELSE false END`)).rows;
  assert.deepEqual(seqs, [], 'sequences: USAGE and SELECT only (nextval), no setval');
});

/** The functions that run as their owner. Each one is a hole in the app role's limits, so a new one must be added here by someone who read it. */
const SECURITY_DEFINER = ['custom_domain_index()', 'drop_old_event_partitions(timestamp with time zone)', 'due_flag_schedules()', 'due_report_schedules(integer,timestamp with time zone)', 'ensure_event_partitions(integer,integer)', 'mark_dpa_acceptances_org_deleted()', 'operator_usage(text)', 'purge_dpa_acceptances()', 'purge_operator_audit_log(timestamp with time zone,integer)'];
/** Trigger functions: run by the trigger, never called by the app role. */
const TRIGGER_ONLY = ['mark_dpa_acceptances_org_deleted()'];
const APP_EXECUTES = [...SECURITY_DEFINER.filter((f) => !TRIGGER_ONLY.includes(f)), 'st_pageview_fact(events)', 'st_url_host(text)', 'st_url_path(text)', 'st_version_gt(text,text)', 'st_visit_source(jsonb)'].sort();

test('functions: none open to every role, owner-run ones listed and safe from the caller\'s temporary objects', async () => {
  const fns = (await owner.query<{ sig: string; definer: boolean; config: string[] | null; public: boolean; app: boolean; backup: boolean }>(`
    SELECT p.oid::regprocedure::text AS sig, p.prosecdef AS definer, p.proconfig AS config,
           EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public,
           has_function_privilege('sheeptrack_app', p.oid, 'EXECUTE') AS app,
           (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sheeptrack_backup') AND has_function_privilege('sheeptrack_backup', p.oid, 'EXECUTE')) AS backup
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`)).rows;
  assert.ok(fns.length >= 10, `only ${fns.length} functions found`);
  assert.deepEqual(fns.filter((f) => f.public).map((f) => f.sig), [], 'no function is executable by PUBLIC');
  assert.deepEqual(fns.filter((f) => f.backup).map((f) => f.sig), [], 'the backup role runs no function');
  assert.deepEqual(fns.filter((f) => f.app).map((f) => f.sig).sort(), APP_EXECUTES, 'the app role executes what it calls, not the repair tools');
  assert.deepEqual(fns.filter((f) => f.definer).map((f) => f.sig).sort(), SECURITY_DEFINER);
  for (const f of fns.filter((x) => x.definer)) {
    const path = f.config?.find((c) => c.startsWith('search_path='));
    assert.match(path ?? '', /^search_path=.*\bpg_temp"?$/, `${f.sig} pins its search_path with pg_temp last (${path})`);
  }
});

test('defaults: a table, a partition or a function created later gets the same limits', async () => {
  await owner.query('BEGIN');
  try {
    await owner.query('CREATE TABLE public.grants_probe (id int)');
    await owner.query('CREATE FUNCTION public.grants_probe_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$');
    await owner.query('SELECT ensure_event_partitions(0, 12)'); // creates the partitions not yet there, like the daily job a few months from now
    const newest = (await owner.query(`SELECT max(c.relname) AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname ~ '^events_[0-9]{6}$'`)).rows[0].name;
    const [r] = (await owner.query(`
      SELECT has_table_privilege('sheeptrack_app', 'public.grants_probe', 'SELECT,INSERT,UPDATE,DELETE') AS "appRows",
             has_table_privilege('sheeptrack_app', 'public.grants_probe', 'TRUNCATE') OR has_table_privilege('sheeptrack_app', 'public.grants_probe', 'REFERENCES')
               OR has_table_privilege('sheeptrack_app', 'public.grants_probe', 'TRIGGER') AS "appMore",
             has_table_privilege('sheeptrack_app', $1::regclass, 'SELECT') AS "appPartition",
             has_function_privilege('sheeptrack_app', 'public.grants_probe_fn()', 'EXECUTE') AS "appFn",
             EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.proname = 'grants_probe_fn' AND a.grantee = 0) AS "publicFn"`, [newest])).rows;
    assert.deepEqual(r, { appRows: true, appMore: false, appPartition: false, appFn: false, publicFn: false });
    if (backupUrl) {
      const [b] = (await owner.query(`
        SELECT has_table_privilege('sheeptrack_backup', 'public.grants_probe', 'SELECT') AS "readsTable", has_table_privilege('sheeptrack_backup', $1::regclass, 'SELECT') AS "readsPartition",
               has_table_privilege('sheeptrack_backup', 'public.grants_probe', 'INSERT') OR has_table_privilege('sheeptrack_backup', 'public.grants_probe', 'UPDATE')
                 OR has_table_privilege('sheeptrack_backup', 'public.grants_probe', 'DELETE') OR has_table_privilege('sheeptrack_backup', 'public.grants_probe', 'TRUNCATE') AS writes`, [newest])).rows;
      assert.deepEqual(b, { readsTable: true, readsPartition: true, writes: false }, 'the backup role reads new tables and partitions (pg_dump reads each partition)');
    }
  } finally {
    await owner.query('ROLLBACK');
  }
});

test('the app role cannot change the schema, other roles, the server or its own limits', async () => {
  for (const sql of [
    'CREATE TABLE public.grants_x (id int)', 'CREATE TEMP TABLE grants_x (id int)', 'CREATE SCHEMA grants_x',
    'CREATE FUNCTION public.grants_x() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', 'CREATE FUNCTION pg_temp.grants_x() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    'ALTER TABLE events ADD COLUMN grants_x int', 'ALTER TABLE events DISABLE ROW LEVEL SECURITY', 'DROP POLICY tenant_isolation ON events', 'DROP TABLE annotations',
    'TRUNCATE consent_logs', 'TRUNCATE events', 'CREATE INDEX grants_x ON events (name)',
    'SELECT count(*) FROM _prisma_migrations', 'SELECT count(*) FROM events_default',
    `UPDATE audit_log SET action = action WHERE false`, `UPDATE feature_flag_history SET version = version WHERE false`, `UPDATE consent_logs SET id = id WHERE false`,
    `UPDATE operator_audit_log SET actor = actor WHERE false`, `DELETE FROM operator_audit_log WHERE false`,
    'SELECT rebuild_pageview_facts()',
    'SET ROLE postgres', 'CREATE ROLE grants_x', 'ALTER ROLE sheeptrack_app BYPASSRLS', 'ALTER ROLE sheeptrack_app CREATEDB', `CREATE DATABASE grants_x`,
    `SELECT pg_read_file('/etc/hostname')`, `COPY (SELECT 1) TO PROGRAM 'true'`, `COPY (SELECT 1) TO '/tmp/grants_x'`,
  ]) await refused(app, sql);
  await refused(app, 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements', '42501');
  // Row-level security cannot be switched off: with row_security off a query that RLS would filter is refused instead of seeing all rows.
  await app.query('SET row_security = off');
  try {
    await refused(app, 'SELECT count(*) FROM events');
  } finally {
    await app.query('RESET row_security');
  }
  // The owner-run partition functions only accept what the application asks for.
  await refused(app, `SELECT drop_old_event_partitions('infinity')`, '22023');
  await refused(app, `SELECT drop_old_event_partitions('-infinity')`, '22023');
  await refused(app, 'SELECT drop_old_event_partitions(NULL)', '22023');
  await refused(app, 'SELECT ensure_event_partitions(0, 13)', '22023');
  await refused(app, 'SELECT ensure_event_partitions(-1, 3)', '22023');
  await refused(app, 'SELECT ensure_event_partitions(0, NULL)', '22023');
  await app.query('SELECT ensure_event_partitions(0, 3)'); // what the daily job calls
  const cutoff = new Date(Date.now() - 400 * 86_400_000);
  assert.equal(typeof (await app.query('SELECT drop_old_event_partitions($1::timestamptz) AS n', [cutoff])).rows[0].n, 'number');
});

/**
 * Runs fn as the app role inside an owner transaction that is rolled back: the retention settings of every project and the partitions
 * created for the test never leak into the other tests sharing this database.
 */
async function asAppRolledBack(setup: string[], fn: (c: pg.Client) => Promise<void>): Promise<void> {
  await owner.query('BEGIN');
  try {
    // At least one project, so that the retention UPDATEs in `setup` decide the bound even on a fresh database (no project: 395 days).
    await owner.query(`WITH o AS (INSERT INTO organizations (name) VALUES ('grants-retention') RETURNING id)
      INSERT INTO projects (organization_id, name, public_key) SELECT id, 'grants-retention', 'pk_' || md5(random()::text) FROM o`);
    for (const sql of setup) await owner.query(sql);
    await owner.query('SET LOCAL ROLE sheeptrack_app');
    await fn(owner);
  } finally {
    await owner.query('ROLLBACK');
  }
}
const partitionExists = async (c: pg.Client, name: string) => (await c.query('SELECT to_regclass($1) IS NOT NULL AS e', [`public.${name}`])).rows[0].e as boolean;
/** events_YYYYMM of the month `back` months before the current one (UTC), with its bounds. */
function monthPartition(back: number) {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  const name = `events_${from.getUTCFullYear()}${String(from.getUTCMonth() + 1).padStart(2, '0')}`;
  // Other tests leave events of past months in events_default; they would block the new partition (rolled back with the rest).
  return { name, ddl: `DELETE FROM public.events_default WHERE ts >= '${from.toISOString()}' AND ts < '${to.toISOString()}';
    CREATE TABLE IF NOT EXISTS public.${name} PARTITION OF public.events FOR VALUES FROM ('${from.toISOString()}') TO ('${to.toISOString()}')` };
}

test('drop_old_event_partitions: a cutoff later than the longest retention is clamped, nothing a project keeps is dropped', async () => {
  // Every project keeps events 365 days; the app role asks for "two days ago" (or now): the months of the last year must all stay.
  const parts = [monthPartition(1), monthPartition(3), monthPartition(11)];
  const old = monthPartition(14); // ended about 13 months ago: past 365 days, so the clamped call still drops it
  await asAppRolledBack(['UPDATE projects SET retention_events_days = 365', old.ddl, ...parts.map((p) => p.ddl)], async (c) => {
    await c.query(`SELECT drop_old_event_partitions(now() - interval '2 days')`);
    await c.query('SELECT drop_old_event_partitions(now())');
    for (const p of parts) assert.equal(await partitionExists(c, p.name), true, `${p.name} is kept`);
    assert.equal(await partitionExists(c, old.name), false, `${old.name} is dropped`);
  });
});

test('drop_old_event_partitions: shortest allowed retention (1 day) and an app clock slightly ahead of the database still succeed', async () => {
  // retention.service sends app_now - 1 day; with the app clock 1 s ahead that is later than db_now - 1 day. It must not fail, and it
  // drops the months that are entirely older than one day (the previous month is past once we are beyond the 1st of this month).
  const prev = monthPartition(1);
  const old = monthPartition(14);
  await asAppRolledBack(['UPDATE projects SET retention_events_days = 1', prev.ddl, old.ddl], async (c) => {
    const n = (await c.query(`SELECT drop_old_event_partitions(now() - interval '1 day' + interval '1 second') AS n`)).rows[0].n as number;
    assert.ok(n >= 1, `at least the month 14 months ago is dropped (n = ${n})`);
    assert.equal(await partitionExists(c, old.name), false);
    // The previous month tells a 1-day bound from the 395-day default; it ended less than a day ago on the 1st of a month (UTC).
    if (new Date().getUTCDate() >= 3) assert.equal(await partitionExists(c, prev.name), false, `${prev.name} is past a 1-day retention`);
    assert.equal(await partitionExists(c, monthPartition(0).name), true, 'the current month stays');
  });
});

test('owner-run functions ignore the caller\'s temporary objects (even if TEMPORARY were granted back)', async () => {
  // Before 20261215000000_db_grants_hardening a temporary view named feature_flags made due_flag_schedules() run the caller's code as
  // the owner (a superuser). The view below raises if it is ever read: every call must reach the real tables instead.
  await owner.query(`GRANT TEMPORARY ON DATABASE ${owner.escapeIdentifier(db)} TO sheeptrack_app`);
  const c = await connect(process.env.DATABASE_URL);
  try {
    await c.query(`CREATE FUNCTION pg_temp.hijack() RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'temporary object used as %', current_user; END $$`);
    await c.query(`CREATE TEMP VIEW feature_flags AS SELECT pg_temp.hijack() AS organization_id, pg_temp.hijack() AS id, now() AS schedule_on, now() AS schedule_off`);
    await c.query(`CREATE TEMP VIEW events_default AS SELECT pg_temp.hijack() AS x`);
    await c.query(`CREATE TEMP VIEW events AS SELECT pg_temp.hijack() AS x`);
    await c.query(`CREATE TEMP VIEW pageview_facts AS SELECT pg_temp.hijack() AS ts`);
    await c.query(`CREATE TEMP VIEW org_usage AS SELECT pg_temp.hijack() AS organization_id, 'm'::text AS metric, 1::bigint AS value, 'p'::text AS period`);
    await c.query(`CREATE TEMP VIEW report_schedules AS SELECT pg_temp.hijack() AS organization_id, pg_temp.hijack() AS id, true AS enabled, now() AS next_run_at`);
    await c.query(`CREATE TEMP VIEW custom_domains AS SELECT pg_temp.hijack() AS id`);
    await c.query(`CREATE TEMP VIEW projects AS SELECT pg_temp.hijack() AS id`);
    await c.query('SELECT * FROM due_flag_schedules()');
    await c.query('SELECT * FROM due_report_schedules()');
    await c.query('SELECT ensure_event_partitions(0, 3)');
    await c.query('SELECT drop_old_event_partitions($1::timestamptz)', [new Date(Date.now() - 4000 * 86_400_000)]);
    await c.query(`SELECT * FROM operator_usage('2026-01')`);
    await c.query('SELECT * FROM custom_domain_index()');
  } finally {
    await c.end();
    await owner.query(`REVOKE TEMPORARY ON DATABASE ${owner.escapeIdentifier(db)} FROM sheeptrack_app`);
  }
});

test('backup role: reads every row of this database, writes nothing, runs nothing, and pg_dump works with it', { skip: backupUrl ? false : 'DATABASE_BACKUP_URL is not set' }, async () => {
  const b = await connect(backupUrl);
  try {
    // pg_dump turns row_security off and fails if RLS would hide a row: this only works because the role bypasses RLS.
    await b.query('SET row_security = off');
    await b.query('SELECT count(*) FROM events');
    await b.query('SELECT count(*) FROM events_default');
    await b.query('SELECT count(*) FROM _prisma_migrations');
    for (const sql of [
      `INSERT INTO operator_audit_log (actor, action) VALUES ('x', 'x')`, 'UPDATE organizations SET name = name WHERE false', 'DELETE FROM events WHERE false',
      'TRUNCATE audit_log', 'CREATE TABLE public.grants_x (id int)', 'CREATE TEMP TABLE grants_x (id int)',
      'SELECT * FROM due_flag_schedules()', 'SELECT * FROM due_report_schedules()', 'SELECT ensure_event_partitions(0, 3)', `SELECT * FROM operator_usage('2026-01')`, 'SELECT * FROM custom_domain_index()', 'SELECT st_url_path($$x$$)',
      'SET ROLE sheeptrack_app',
    ]) await refused(b, sql);
  } finally {
    await b.end();
  }
  await run('pg_dump', ['--dbname', backupUrl!, '--format=custom', '--no-owner', '--no-sync', '--file', devNull], { timeout: 120_000 });
});

test('migrate.mjs confines the runtime roles again at every start, and refuses an app role that owns an object', async () => {
  const dbIdent = owner.escapeIdentifier(db);
  await owner.query('DROP ROLE IF EXISTS sheeptrack_grants_probe');
  await owner.query('CREATE ROLE sheeptrack_grants_probe NOLOGIN');
  try {
    await owner.query('GRANT sheeptrack_grants_probe TO sheeptrack_app');
    await owner.query('ALTER ROLE sheeptrack_app CREATEDB');
    await owner.query(`GRANT TEMPORARY ON DATABASE ${dbIdent} TO PUBLIC`);
    if (backupUrl) {
      await owner.query('GRANT sheeptrack_grants_probe TO sheeptrack_backup');
      await owner.query('GRANT INSERT ON plans TO sheeptrack_backup');
    }
    await migrate();
    await migrate(); // idempotent
    const [r] = (await owner.query(`
      SELECT (SELECT rolcreatedb FROM pg_roles WHERE rolname = 'sheeptrack_app') AS createdb,
             (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE g.rolname = 'sheeptrack_grants_probe') AS members,
             has_database_privilege('sheeptrack_app', $1, 'TEMPORARY') AS temp`, [db])).rows;
    assert.deepEqual(r, { createdb: false, members: 0, temp: false });
    if (backupUrl) assert.equal((await owner.query(`SELECT has_table_privilege('sheeptrack_backup', 'plans', 'INSERT') AS w`)).rows[0].w, false);

    await owner.query('CREATE TABLE public.grants_owned_probe (id int)');
    await owner.query('ALTER TABLE public.grants_owned_probe OWNER TO sheeptrack_app');
    await assert.rejects(migrate(), (e: { stderr?: string }) => {
      assert.match(e.stderr ?? '', /sheeptrack_app owns table grants_owned_probe/);
      return true;
    });
  } finally {
    await owner.query('DROP TABLE IF EXISTS public.grants_owned_probe');
    await owner.query('ALTER ROLE sheeptrack_app NOCREATEDB');
    await owner.query(`REVOKE TEMPORARY ON DATABASE ${dbIdent} FROM PUBLIC`);
    if (backupUrl) await owner.query('REVOKE INSERT ON plans FROM sheeptrack_backup');
    await owner.query('DROP ROLE sheeptrack_grants_probe'); // also ends its memberships
  }
});
