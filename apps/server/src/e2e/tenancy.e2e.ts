// FR-PRJ-03, FR-ORG-03, SEC-19: no data leaks between organizations or between projects, on EVERY GET /api/v1
// route registered in the router (routes added later by other modules are covered automatically), plus direct RLS checks.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, uuid7, type Harness } from './harness.js';
import { tenantRoutes, unclassifiedRoutes } from './routes.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let p1: { id: string; name: string; publicKey: string };
let p2: { id: string; name: string; publicKey: string };
let keySecret: string;
let keyId: string;
let invitationId: string;
const sessionId = `ses_${randomUUID()}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'leak-a');
  B = await signup(h.base, 'leak-b');
  const mk = async (name: string) => (await A.client.req('POST', '/api/v1/projects', { name })).json;
  p1 = await mk(`secret-p1-${randomUUID()}`);
  p2 = await mk(`secret-p2-${randomUUID()}`);
  assert.ok(p1.id && p2.id);
  const k = await A.client.req('POST', `/api/v1/projects/${p1.id}/api-keys`, { name: 'ci', scopes: ['read', 'export'] });
  assert.equal(k.status, 201);
  keySecret = k.json.secret;
  keyId = k.json.id;
  invitationId = (await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: 'invitee@e2e.test', role: 'viewer' })).json.id;
  // Tenant data in both projects of A: events, session, person, issue.
  for (const p of [p1, p2]) {
    const r = await new Client(h.base).req('POST', '/i/v1/events', {
      api_key: p.publicKey, sent_at: new Date().toISOString(),
      batch: [
        { id: uuid7(), event: '$pageview', ts: new Date().toISOString(), distinct_id: 'anon_leak', session_id: sessionId, props: { url: `/secret-${p.id}` } },
        { id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'anon_leak', session_id: sessionId, props: { type: 'Error', message: `boom-${p.id}` } },
      ],
    });
    assert.equal(r.status, 202, r.text);
  }
});

after(() => h?.close());

/** GET routes of the Express router (Express 5: app.router.stack). */
function getRoutes(): string[] {
  const express = h.app.getHttpAdapter().getInstance();
  const stack: any[] = (express.router ?? express._router).stack;
  return [...new Set(stack.filter((l) => l.route?.methods?.get && typeof l.route.path === 'string' && l.route.path.startsWith('/api/v1/')).map((l) => l.route.path as string))];
}

function fill(path: string, values: Record<string, string>) {
  return path.replace(/:(\w+)/g, (_, name: string) => values[name] ?? randomUUID());
}

const leaks = (text: string, markers: string[]) => markers.filter((m) => text.includes(m));

// Runs with the commercial edition when it is built (CI builds it): its routes are swept with the core ones, so a module route
// added without @Capability() or @NoCapability() fails here, not only in ee/server's own e2e.
test('custom roles: every tenant route of the app, edition included, declares a capability or @NoCapability()', () => {
  const routes = tenantRoutes(h);
  assert.ok(routes.length >= 120, `only ${routes.length} tenant routes`);
  assert.deepEqual(unclassifiedRoutes(routes), []);
});

test('router exposes the expected GET routes', () => {
  const routes = getRoutes();
  for (const r of ['/api/v1/projects', '/api/v1/projects/:projectId', '/api/v1/organizations/:orgId/usage', '/api/v1/me']) assert.ok(routes.includes(r), r);
});

test('owner of A can read its own routes (positive control)', async () => {
  const values = { projectId: p1.id, orgId: A.orgId, userId: A.userId, keyId, invitationId, sessionId };
  for (const path of ['/api/v1/projects/:projectId', '/api/v1/organizations/:orgId', '/api/v1/projects/:projectId/api-keys']) {
    const r = await A.client.req('GET', fill(path, values));
    assert.equal(r.status, 200, path);
    assert.ok(r.text.includes(p1.id) || r.text.includes(A.orgId) || r.text.includes(keyId), path);
  }
});

test('organization B sees nothing of organization A on any GET route', async () => {
  const markers = [A.orgId, p1.id, p2.id, p1.name, p2.name, p1.publicKey, A.email, keyId, `boom-${p1.id}`, `/secret-${p1.id}`];
  const values = { projectId: p1.id, orgId: A.orgId, userId: A.userId, keyId, invitationId, sessionId, id: p1.id };
  const routes = getRoutes();
  assert.ok(routes.length >= 12, `only ${routes.length} GET routes found`);
  let denied = 0;
  for (const path of routes) {
    const url = fill(path, values);
    const r = await B.client.req('GET', url);
    assert.ok(!leaks(r.text, markers).length, `${url} → ${r.status} leaked ${leaks(r.text, markers).join(', ')}`);
    if ([401, 403, 404].includes(r.status)) denied++;
  }
  assert.ok(denied >= 10, 'foreign ids are refused, not just filtered');
});

test('API key of project 1 sees nothing of project 2 (same organization)', async () => {
  const keyClient = new Client(h.base, { authorization: `Bearer ${keySecret}` });
  const markers = [p2.id, p2.name, p2.publicKey, `boom-${p2.id}`, `/secret-${p2.id}`];
  const values = { projectId: p2.id, orgId: A.orgId, userId: A.userId, keyId, invitationId, sessionId, id: p2.id };
  let ok = 0;
  for (const path of getRoutes()) {
    const r = await keyClient.req('GET', fill(path, values));
    assert.ok(r.status >= 400 || !leaks(r.text, markers).length, `${path} → ${r.status} leaked ${leaks(r.text, markers).join(', ')}`);
    if (r.status < 400) ok++;
  }
  assert.ok(ok > 0, 'some org-level routes are readable by the key');
  // and the key does reach its own project
  assert.equal((await keyClient.req('GET', `/api/v1/projects/${p1.id}`)).status, 200);
  assert.equal((await keyClient.req('GET', `/api/v1/projects/${p2.id}`)).status, 404);
  const list = await keyClient.req('GET', '/api/v1/projects');
  assert.deepEqual(list.json.map((p: { id: string }) => p.id), [p1.id]);
});

test('cookie sessions need the CSRF header on writes', async () => {
  const noCsrf = new Client(h.base);
  noCsrf.cookies = new Map([...A.client.cookies].filter(([k]) => k !== 'st_csrf'));
  const r = await noCsrf.req('POST', '/api/v1/projects', { name: 'csrf' }, { cookie: `st_session=${A.client.cookies.get('st_session')}` });
  assert.equal(r.status, 403);
});

test('RLS: without org context the app role sees 0 rows; with context only its org', async () => {
  const { PrismaService } = await import('../core/prisma.service.js');
  const prisma = h.app.get(PrismaService);
  // Every table that carries an organization_id, found in the catalog: a table added later is covered without anyone remembering to list it.
  const catalog = (await h.owner.query<{ name: string; rls: boolean; policies: number; partition: boolean; appCanRead: boolean }>(`
    SELECT quote_ident(c.relname) AS name, c.relrowsecurity AS rls, c.relispartition AS partition,
           (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
           has_table_privilege('sheeptrack_app', c.oid, 'SELECT') AS "appCanRead"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped)
    ORDER BY 1`)).rows;
  const tables = catalog.filter((t) => !t.partition).map((t) => t.name);
  for (const known of ['events', 'sessions', 'issues', 'persons', 'replay_chunks', 'identity_links', 'feature_flags', 'consent_logs', 'consent_configs', 'cohorts', 'audit_log', 'org_usage']) {
    assert.ok(tables.includes(known), `${known} is found by the catalog query`);
  }
  assert.ok(tables.length >= 25, `only ${tables.length} tenant tables found`);
  // The tables read before the tenant is known (sign-in, API key and invitation lookups, membership checks of the guard) cannot sit behind
  // `app.org_id`; the application scopes their queries itself. This list is exact on purpose: a NEW table with an organization_id must either
  // get a tenant_isolation policy or be added here by someone who decided it, and a table that gains RLS must leave the list.
  const WITHOUT_RLS_BY_DESIGN = ['api_keys', 'invitations', 'memberships', 'operator_audit_log', 'org_domains', 'project_members', 'projects', 'share_links', 'sso_connections', 'support_access_grants'];
  assert.deepEqual(catalog.filter((t) => !t.partition && !t.rls).map((t) => t.name), WITHOUT_RLS_BY_DESIGN, 'row level security is on for every table with an organization_id, but the known exceptions');
  assert.deepEqual(catalog.filter((t) => !t.partition && t.rls && !t.policies).map((t) => t.name), [], 'and each has a policy (RLS without one hides everything, which is a bug in the other direction)');
  assert.deepEqual(catalog.filter((t) => t.partition && t.appCanRead).map((t) => t.name), [], 'partitions are not readable by the app role: they would bypass the parent policy');
  const [role] = (await h.owner.query(`SELECT rolsuper, rolbypassrls, (SELECT count(*)::int FROM pg_class c JOIN pg_roles o ON o.oid = c.relowner WHERE o.rolname = 'sheeptrack_app') AS owned FROM pg_roles WHERE rolname = 'sheeptrack_app'`)).rows;
  assert.deepEqual([role.rolsuper, role.rolbypassrls, role.owned], [false, false, 0], 'the app role neither bypasses RLS nor owns a table');
  for (const t of tables.filter((x) => !WITHOUT_RLS_BY_DESIGN.includes(x))) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${t}`);
    assert.equal(Number(n), 0, `${t} visible without context`);
  }
  const [{ n: ownerCount }] = (await h.owner.query('SELECT count(*)::int AS n FROM events WHERE project_id = $1', [p1.id])).rows;
  assert.ok(ownerCount >= 2, 'rows exist (owner view)');
  const mine = await prisma.withOrg(A.orgId, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM events WHERE project_id = ${p1.id}::uuid`);
  assert.equal(Number(mine[0].n), ownerCount);
  const theirs = await prisma.withOrg(B.orgId, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM events WHERE project_id = ${p1.id}::uuid`);
  assert.equal(Number(theirs[0].n), 0);
  // WITH CHECK: org B cannot write rows tagged with org A.
  await assert.rejects(prisma.withOrg(B.orgId, (tx) => tx.issue.create({
    data: { projectId: p1.id, organizationId: A.orgId, fingerprint: 'x', title: 'x', firstSeen: new Date(), lastSeen: new Date() },
  })));
  // Partitions are not reachable directly (would bypass the parent's policy).
  await assert.rejects(prisma.$queryRawUnsafe('SELECT count(*) FROM events_default'));
});

/** Public routes keyed by project but authenticated by a per-project HMAC signature, not by the session (github.e2e: a bad signature changes nothing). */
const SIGNED_WEBHOOKS = /^\/api\/v1\/github\/webhook\//;

/** Open to every role on purpose: a member leaves an organization whatever their role. Covered in account.e2e.ts. */
const LEAVE = /^\/api\/v1\/organizations\/:orgId\/leave$/;

/** Tenant-bound write routes (:orgId or :projectId) of the router, every method but GET/HEAD. */
function writeRoutes(): { method: string; path: string }[] {
  const express = h.app.getHttpAdapter().getInstance();
  const stack: any[] = (express.router ?? express._router).stack;
  return stack.flatMap((l) => {
    const path = l.route?.path;
    if (typeof path !== 'string' || !path.startsWith('/api/v1/') || !/:(orgId|projectId)\b/.test(path) || SIGNED_WEBHOOKS.test(path)) return [];
    return Object.keys(l.route.methods).filter((m) => !['get', 'head', '_all'].includes(m)).map((m) => ({ method: m.toUpperCase(), path }));
  });
}

/** Read-only queries sent as POST (analytics bodies) and the replay seen state, open to viewers by design. */
const VIEWER_WRITES = /^\/api\/v1\/projects\/:projectId\/(insights|analytics|funnels|retention|paths|trends|lifecycle|stickiness|web|query|heatmaps|cohorts\/preview|aggregate|sessions\/:sessionId\/view$)/;

// Last in the file on purpose: a failing guard would mutate organization A.
test('every tenant-bound write refuses a foreign organization (403/404) and a viewer (403), CSRF included', async () => {
  const values = { projectId: p1.id, orgId: A.orgId, userId: A.userId, keyId, invitationId, sessionId, id: p1.id };
  const routes = writeRoutes();
  assert.ok(routes.length >= 30, `only ${routes.length} write routes found`);

  const V = await signup(h.base, 'leak-viewer');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);

  const foreign: string[] = [], viewer: string[] = [];
  let viewerAllowed = 0;
  for (const { method, path } of routes) {
    const url = fill(path, values);
    const b = await B.client.req(method, url, {});
    if (![403, 404].includes(b.status)) foreign.push(`${method} ${path} → ${b.status}`);
    if (LEAVE.test(path)) continue;
    const v = await V.client.req(method, url, {});
    if (VIEWER_WRITES.test(path)) viewerAllowed++;
    else if (v.status !== 403) viewer.push(`${method} ${path} → ${v.status}`);
  }
  assert.deepEqual(foreign, [], 'foreign organization reached a write route');
  assert.deepEqual(viewer, [], 'viewer reached a write route');
  if (process.env.E2E_VERBOSE) console.log(`write sweep: ${routes.length} routes, ${viewerAllowed} read-only POST open to viewers`);
  assert.ok(routes.length - viewerAllowed >= 40, 'most write routes are role-checked');
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM projects WHERE organization_id = $1', [A.orgId])).rows[0].n, 2, 'projects of A untouched');

  // The project list carries the effective role (project override wins), which the dashboard uses to hide actions.
  await h.owner.query(`INSERT INTO project_members (project_id, user_id, organization_id, role) VALUES ($1, $2, $3, 'member')`, [p2.id, V.userId, A.orgId]);
  assert.equal((await V.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status < 300, true);
  const roles = Object.fromEntries((await V.client.req('GET', '/api/v1/projects')).json.map((r: { id: string; role: string }) => [r.id, r.role]));
  assert.deepEqual(roles, { [p1.id]: 'viewer', [p2.id]: 'member' });
  assert.equal((await V.client.req('PATCH', `/api/v1/projects/${p2.id}/cohorts/${randomUUID()}`, {})).status !== 403, true, 'override really grants member writes');
});
