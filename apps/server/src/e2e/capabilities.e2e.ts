// Capabilities in the core, without the commercial edition (this file runs in its own process with SHEEPTRACK_EE=off):
//  - the capability every tenant route needs, against a reviewed snapshot (a new route must be classified on purpose: a capability
//    or @NoCapability(), see tenancy.e2e.ts for the same check with the edition loaded);
//  - a member left with a custom role on a community build falls back to the strictest access instead of getting its base role back.
process.env.SHEEPTRACK_EE = 'off';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { signup, start, type Harness } from './harness.js';
import { snapshotLine, tenantRoutes, unclassifiedRoutes } from './routes.js';

const SNAPSHOT = new URL('../../openapi/capabilities.txt', import.meta.url);
let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let P: { id: string };

before(async () => {
  h = await start();
  A = await signup(h.base, 'cap-core');
  P = (await A.client.req('POST', '/api/v1/projects', { name: `cap-${randomUUID()}` })).json;
});
after(() => h?.close());

test('the capability of every tenant route matches the snapshot (UPDATE_OPENAPI=1 rewrites it)', () => {
  const routes = tenantRoutes(h);
  assert.deepEqual(unclassifiedRoutes(routes), [], 'every tenant route declares a capability or @NoCapability()');
  const lines = routes.map(snapshotLine);
  assert.ok(lines.length >= 120, `only ${lines.length} routes`);
  const text = `${[...new Set(lines)].join('\n')}\n`;
  if (process.env.UPDATE_OPENAPI) {
    writeFileSync(SNAPSHOT, text);
    return;
  }
  assert.equal(text, readFileSync(SNAPSHOT, 'utf8'), 'route capabilities changed: review the diff (docs/api.md, "Custom roles"), then run the e2e with UPDATE_OPENAPI=1');
});

test('without the edition, a custom role cannot be read: the member acts as a viewer without any capability until an admin assigns a built-in role', async () => {
  const X = await signup(h.base, 'cap-x');
  await h.owner.query('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [X.userId, A.orgId, 'admin']);
  const role = (await h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role, removed) VALUES ($1, 'Support', 'admin', ARRAY['view_replays']) RETURNING id`, [A.orgId])).rows[0].id;
  await h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [role, X.userId, A.orgId]);
  assert.equal((await X.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status, 200);

  const replays = await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`);
  assert.equal(replays.status, 403);
  assert.equal(replays.json.error, 'capability_required');
  assert.match(replays.json.message, /cannot be applied on this server/);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/events?limit=1`)).status, 403, 'personal data too, though the role kept it');
  // Refused by the role check (admin route, write route): the message says the role cannot be applied, not the stand-in name.
  const keys = await X.client.req('GET', `/api/v1/projects/${P.id}/api-keys`);
  assert.equal(keys.status, 403, 'not an admin any more');
  assert.match(keys.json.message, /^Your role is a custom role that cannot be applied on this server/);
  const write = await X.client.req('POST', `/api/v1/projects/${P.id}/dashboards`, { name: 'D' });
  assert.equal(write.status, 403, 'no write');
  assert.match(write.json.message, /cannot be applied on this server/);
  assert.doesNotMatch(`${keys.text} ${write.text}`, /unavailable/);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/flags`)).status, 200, 'aggregate reads stay');
  const listed = ((await X.client.req('GET', '/api/v1/projects')).json as { id: string; role: string; restriction: { inactive: boolean; capabilities: string[] } }[]).find((p) => p.id === P.id)!;
  assert.deepEqual([listed.role, listed.restriction.inactive, listed.restriction.capabilities], ['viewer', true, []]);
  // The roles API is in the edition: absent here. A built-in role (core route) lifts the fallback.
  assert.equal((await A.client.req('GET', `/api/v1/organizations/${A.orgId}/custom-roles`)).status, 404);
  const members = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/members`)).json as { userId: string; customRoleId: string | null }[];
  assert.equal(members.find((m) => m.userId === X.userId)?.customRoleId, role, 'the owner sees who has a custom role');
  assert.equal((await A.client.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${X.userId}`, { role: 'member' })).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
  // Deleting the organization takes its roles with it (NO ACTION foreign keys are checked at the end of the statement).
  await h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [role, X.userId, A.orgId]);
  const tmp = await signup(h.base, 'cap-del');
  const r2 = (await h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role) VALUES ($1, 'R', 'member') RETURNING id`, [tmp.orgId])).rows[0].id;
  await h.owner.query('INSERT INTO memberships (user_id, organization_id, role, custom_role_id) VALUES ($1, $2, $3, $4)', [X.userId, tmp.orgId, 'member', r2]);
  await h.owner.query('DELETE FROM organizations WHERE id = $1', [tmp.orgId]);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM custom_roles WHERE id = $1', [r2])).rows[0].n, 0);
});

test('the database refuses what the service never writes: an owner with a custom role, a role of another organization, an owner-based role', async () => {
  const B = await signup(h.base, 'cap-b');
  const foreign = (await h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role) VALUES ($1, 'Theirs', 'viewer') RETURNING id`, [B.orgId])).rows[0].id;
  const mine = (await h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role) VALUES ($1, 'Mine', 'viewer') RETURNING id`, [A.orgId])).rows[0].id;
  const Y = await signup(h.base, 'cap-y');
  await h.owner.query('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [Y.userId, A.orgId, 'member']);
  await assert.rejects(h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [foreign, Y.userId, A.orgId]), /foreign key/);
  await assert.rejects(h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [mine, A.userId, A.orgId]), /owner_no_custom_role/);
  await assert.rejects(h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role) VALUES ($1, 'Boss', 'owner')`, [A.orgId]), /base_role_check/);
  await assert.rejects(h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role) VALUES ($1, 'MINE', 'viewer')`, [A.orgId]), /organization_id_name_key/);
  await h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [mine, Y.userId, A.orgId]);
  await assert.rejects(h.owner.query('DELETE FROM custom_roles WHERE id = $1', [mine]), /foreign key/, 'a role in use cannot be deleted under the members');
  // Tenant isolation: the app role sees no custom role without the organization context.
  const app = new (await import('pg')).default.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  try {
    assert.equal((await app.query('SELECT count(*)::int AS n FROM custom_roles')).rows[0].n, 0);
    await app.query('BEGIN');
    await app.query(`SELECT set_config('app.org_id', $1, true)`, [A.orgId]);
    const seen = (await app.query('SELECT organization_id FROM custom_roles')).rows as { organization_id: string }[];
    assert.ok(seen.length >= 1 && seen.every((r) => r.organization_id === A.orgId));
    await app.query('ROLLBACK');
  } finally { await app.end(); }
});

test('without the edition, the strict fallback hides personal data inside the analyses too: no breakdown, no property filter; dashboards say why per widget', async () => {
  const X = await signup(h.base, 'cap-pd');
  await h.owner.query('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [X.userId, A.orgId, 'member']);
  const role = (await h.owner.query(`INSERT INTO custom_roles (organization_id, name, base_role, removed) VALUES ($1, $2, 'member', '{}') RETURNING id`, [A.orgId, `pd-${randomUUID().slice(0, 6)}`])).rows[0].id;
  await h.owner.query('UPDATE memberships SET custom_role_id = $1 WHERE user_id = $2 AND organization_id = $3', [role, X.userId, A.orgId]);
  assert.equal((await X.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status, 200);
  const trends = { interval: 'day', series: [{ id: 'A', event: 'signup' }] };
  const by = await X.client.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, { ...trends, breakdown: { property: 'email' } });
  assert.deepEqual([by.status, by.json.error, by.json.capability, by.json.reason], [403, 'capability_required', 'view_personal_data', 'breakdown'], by.text);
  assert.match(by.json.message, /cannot be applied on this server/);
  const filtered = await X.client.req('POST', `/api/v1/projects/${P.id}/analytics/funnel`, { steps: [{ event: 'a' }, { event: 'b' }], filters: { properties: [{ key: 'email', op: 'set' }] } });
  assert.deepEqual([filtered.status, filtered.json.reason], [403, 'property_filter']);
  assert.equal((await X.client.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, trends)).status, 201, 'aggregates stay');
  const d = await A.client.req('POST', `/api/v1/projects/${P.id}/dashboards`, { name: 'pd', widgets: [
    { type: 'trends', title: 'Plain', params: trends }, { type: 'trends', title: 'By plan', params: { ...trends, breakdown: { property: 'plan' } } },
  ] });
  assert.equal(d.status, 201, d.text);
  const res = (await X.client.req('GET', `/api/v1/projects/${P.id}/dashboards/${d.json.id}/results`)).json as { result?: unknown; code?: string; reason?: string }[];
  assert.ok(res[0].result && !res[0].code);
  assert.deepEqual([res[1].code, res[1].reason, res[1].result], ['capability_required', 'breakdown', undefined]);
  assert.equal((await A.client.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, { ...trends, breakdown: { property: 'email' } })).status, 201, 'the owner is never restricted');
});
