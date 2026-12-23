// Custom roles (module custom_roles): the role API (module gate, validation, tenancy, roles), the capability sweep over every route of
// the app, API keys and MCP tools acting for a restricted member, per-project assignment, revocation, deletion with a replacement,
// and what a lapsed module keeps enforcing.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { CAPABILITIES, type Capability } from '@sheeptrack/server/auth/capabilities.js';
import { ROLE_RANK } from '@sheeptrack/server/auth/decorators.js';
import { Client, grantModules, signup, start, uuid7, type Harness } from '@sheeptrack/server/e2e/harness.js';
import { fillPath, guardFor, snapshotLine, tenantRoutes, unclassifiedRoutes, type RouteEntry } from '@sheeptrack/server/e2e/routes.js';
import { edition } from '../index.js';

const EE_SNAPSHOT = new URL('../../openapi/capabilities.txt', import.meta.url);

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>; // owner of the organization under test
let B: Awaited<ReturnType<typeof signup>>; // another organization
let C: Awaited<ReturnType<typeof signup>>; // an organization without the module
let P: { id: string }; // project of A
let Q: { id: string }; // second project of A
let lapsed = false; // flips A's module off for the lapse test
const roles = (o: { orgId: string }) => `/api/v1/organizations/${o.orgId}/custom-roles`;
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  A = await signup(h.base, 'cr-a'); B = await signup(h.base, 'cr-b'); C = await signup(h.base, 'cr-c');
  await grantModules(h, (orgId, key) => orgId !== C.orgId && !(lapsed && orgId === A.orgId && key === 'custom_roles'));
  P = (await A.client.req('POST', '/api/v1/projects', { name: `cr-p-${randomUUID()}` })).json;
  Q = (await A.client.req('POST', '/api/v1/projects', { name: `cr-q-${randomUUID()}` })).json;
});
after(() => h?.close());

/** A new account, member of A with `role`, its session switched to A. */
async function member(role: 'viewer' | 'member' | 'admin', label: string = role) {
  const u = await signup(h.base, `cr-${label}`);
  await q('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [u.userId, A.orgId, role]);
  assert.equal((await u.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status, 200);
  return u;
}

async function createRole(baseRole: string, removed: string[], name = `r-${randomUUID().slice(0, 8)}`) {
  const r = await A.client.req('POST', roles(A), { name, baseRole, removed });
  assert.equal(r.status, 201, r.text);
  return r.json as { id: string; name: string; removed: string[]; baseRole: string };
}
const assign = (userId: string, customRoleId: string | null) => A.client.req('PUT', `/api/v1/organizations/${A.orgId}/members/${userId}/custom-role`, { customRoleId });

test('module: listed as implemented; without it the API answers 402 for setup, reading stays open', async () => {
  const m = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(m.json.info.custom_roles.implemented, true);
  const list = await C.client.req('GET', roles(C));
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.moduleActive, false);
  assert.deepEqual(list.json.roles, []);
  const r = await C.client.req('POST', roles(C), { name: 'Support', baseRole: 'member', removed: [] });
  assert.equal(r.status, 402, r.text);
  assert.deepEqual([r.json.error, r.json.module], ['module_required', 'custom_roles']);
  assert.equal((await q('SELECT count(*)::int AS n FROM custom_roles WHERE organization_id = $1', [C.orgId])).rows[0].n, 0, 'nothing written');
  const ok = await A.client.req('GET', roles(A));
  assert.equal(ok.json.moduleActive, true);
  assert.equal(ok.json.capabilities.length, CAPABILITIES.length);
  assert.equal(ok.json.capabilities.find((c: { key: string }) => c.key === 'manage_members').locked, true);
});

test('create: validation at the bounds, case-insensitive unique names, owner base refused; update and audit', async () => {
  for (const body of [
    { name: '', baseRole: 'member', removed: [] }, { name: 'x'.repeat(61), baseRole: 'member', removed: [] }, { name: '   ', baseRole: 'member', removed: [] },
    { name: 'Ok', baseRole: 'owner', removed: [] }, { name: 'Ok', baseRole: 'member', removed: ['fly'] }, { name: 'Ok', baseRole: 'member' },
    { name: 'Ok', baseRole: 'member', removed: ['view_replays', 'view_replays'] }, { name: 'Admin', baseRole: 'member', removed: [] },
  ]) assert.equal((await A.client.req('POST', roles(A), body)).status, 400, JSON.stringify(body));
  const r = await createRole('member', ['view_replays'], ` Support  ${randomUUID().slice(0, 4)} `);
  assert.match(r.name, /^Support \w{4}$/, 'trimmed and squeezed');
  assert.deepEqual(r.removed, ['view_replays', 'manage_members'], 'manage_members is always removed');
  const dup = await A.client.req('POST', roles(A), { name: r.name.toUpperCase(), baseRole: 'viewer', removed: [] });
  assert.equal(dup.status, 409, dup.text);
  assert.equal((await A.client.req('POST', roles(A), { name: 'x'.repeat(60), baseRole: 'viewer', removed: [] })).status, 201, '60 characters fit');
  const up = await A.client.req('PATCH', `${roles(A)}/${r.id}`, { removed: ['export_data'], description: 'Helps customers' });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual(up.json.removed, ['export_data', 'manage_members']);
  assert.equal((await A.client.req('PATCH', `${roles(A)}/${randomUUID()}`, { name: 'Nope' })).status, 404);
  const audit = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/audit`)).json as { action: string; target: string }[];
  assert.ok(audit.some((a) => a.action === 'custom_role.create' && a.target === r.id));
  assert.ok(audit.some((a) => a.action === 'custom_role.update' && a.target === r.id));
});

test('tenancy and roles: another organization gets 404, a viewer or a member 403, on every route of the API', async () => {
  const r = await createRole('member', []);
  const V = await member('viewer'); const M = await member('member');
  const calls: [string, string, unknown?][] = [
    ['GET', roles(A)], ['POST', roles(A), { name: 'Z', baseRole: 'viewer', removed: [] }], ['PATCH', `${roles(A)}/${r.id}`, { name: 'Z' }],
    ['DELETE', `${roles(A)}/${r.id}?replaceWith=member`], ['PUT', `/api/v1/organizations/${A.orgId}/members/${M.userId}/custom-role`, { customRoleId: r.id }],
    ['PUT', `/api/v1/projects/${P.id}/members/${M.userId}/custom-role`, { customRoleId: r.id }],
  ];
  for (const [method, path, body] of calls) {
    assert.equal((await B.client.req(method, path, body)).status, 404, `foreign ${method} ${path}`);
    assert.equal((await V.client.req(method, path, body)).status, 403, `viewer ${method} ${path}`);
    assert.equal((await M.client.req(method, path, body)).status, 403, `member ${method} ${path}`);
  }
  // A role of another organization cannot be assigned here (the composite foreign key backs the service check).
  const foreign = (await B.client.req('POST', roles(B), { name: 'Theirs', baseRole: 'viewer', removed: [] })).json;
  assert.equal((await assign(M.userId, foreign.id)).status, 404);
  assert.equal((await q('SELECT custom_role_id FROM memberships WHERE user_id = $1 AND organization_id = $2', [M.userId, A.orgId])).rows[0].custom_role_id, null);
});

test('every capability: a member whose role removes it gets 403 capability_required on every route needing it, and keeps the rest', async () => {
  const routes = tenantRoutes(h);
  assert.ok(routes.length >= 120, `only ${routes.length} tenant routes found`);
  for (const c of CAPABILITIES) assert.ok(routes.some((r) => r.capabilities.includes(c)), `no route declares ${c}`);
  const decide = guardFor(h);
  const X = await member('admin', 'sweep');
  const values = { orgId: A.orgId, projectId: P.id, userId: A.userId };
  const reachable = (r: RouteEntry) => ROLE_RANK[r.minRole] <= ROLE_RANK.admin;
  const failures: string[] = [];
  let refused = 0, kept = 0;
  for (const c of CAPABILITIES) {
    const role = await createRole('admin', [c], `no-${c}`);
    assert.equal((await assign(X.userId, role.id)).status, 200);
    for (const r of routes.filter(reachable)) {
      const d = await decide(X.client, r, values);
      const needs = r.capabilities.filter((x) => role.removed.includes(x));
      if (needs.length) {
        if (d.ok || d.status !== 403 || d.body.error !== 'capability_required' || !needs.includes(d.body.capability as Capability)) failures.push(`${c}: ${r.method} ${r.path} not refused (${JSON.stringify(d)})`);
        else refused++;
      } else if (!d.ok) failures.push(`${c}: ${r.method} ${r.path} refused (${JSON.stringify(d)})`);
      else kept++;
    }
    // Over HTTP too, for the routes the role refuses (nothing runs: the guard answers first).
    for (const r of routes.filter((x) => reachable(x) && x.capabilities.includes(c) && c !== 'manage_members')) {
      const res = await X.client.req(r.method, fillPath(r.path, values), r.method === 'GET' ? undefined : {});
      if (res.status !== 403 || res.json?.error !== 'capability_required') failures.push(`HTTP ${c}: ${r.method} ${r.path} → ${res.status} ${res.text.slice(0, 120)}`);
      else assert.match(res.json.message, new RegExp(`Your role "no-${c}" does not allow you to`));
    }
  }
  assert.deepEqual(failures, []);
  assert.ok(refused > 60 && kept > 500, `refused ${refused}, kept ${kept}`);
  assert.equal((await q('SELECT count(*)::int AS n FROM projects WHERE organization_id = $1', [A.orgId])).rows[0].n, 2, 'projects untouched');
});

test('a role based on viewer cannot write anything, over HTTP, even for an admin membership', async () => {
  const X = await member('admin', 'viewer-based');
  const role = await createRole('viewer', []);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  assert.equal((await q('SELECT role FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0].role, 'viewer', 'membership follows the base');
  const values = { orgId: A.orgId, projectId: P.id, userId: A.userId };
  const writes = tenantRoutes(h).filter((r) => r.write && !/\/leave$/.test(r.path));
  assert.ok(writes.length >= 80, `only ${writes.length} write routes`);
  const reached: string[] = [];
  for (const r of writes) {
    const res = await X.client.req(r.method, fillPath(r.path, values), {});
    if (res.status !== 403) reached.push(`${r.method} ${r.path} → ${res.status} ${res.text.slice(0, 160)}`);
  }
  assert.deepEqual(reached, []);
  // Reading still works.
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/flags`)).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
});

test('member management stays with unrestricted admins: a custom role keeping everything still cannot invite, change roles or assign roles', async () => {
  const X = await member('admin', 'no-manage');
  const role = await createRole('admin', []);
  const T = await member('member', 'target');
  assert.equal((await assign(X.userId, role.id)).status, 200);
  for (const [method, path, body] of [
    ['POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `x-${randomUUID()}@e2e.test`, role: 'admin' }],
    ['PATCH', `/api/v1/organizations/${A.orgId}/members/${X.userId}`, { role: 'admin' }],
    ['PATCH', `/api/v1/organizations/${A.orgId}/members/${T.userId}`, { role: 'admin' }],
    ['PUT', `/api/v1/organizations/${A.orgId}/members/${X.userId}/custom-role`, { customRoleId: null }],
    ['PUT', `/api/v1/projects/${P.id}/members/${X.userId}`, { role: 'admin' }],
    ['POST', roles(A), { name: 'Escalate', baseRole: 'admin', removed: [] }],
  ] as const) {
    const r = await X.client.req(method, path, body);
    assert.equal(r.status, 403, `${method} ${path} ${r.text}`);
    assert.equal(r.json.capability, 'manage_members');
  }
  // It still manages what it kept: project settings.
  assert.equal((await X.client.req('PATCH', `/api/v1/projects/${Q.id}`, { name: `renamed-${randomUUID().slice(0, 6)}` })).status, 200);
  // Owners are never restricted.
  assert.equal((await assign(A.userId, role.id)).status, 409);
});

test('the project and organization lists carry the restriction the dashboard hides actions with; a project assignment wins on its project', async () => {
  const X = await member('member', 'lists');
  const noReplays = await createRole('member', ['view_replays']);
  const noFlags = await createRole('member', ['manage_flags']);
  assert.equal((await assign(X.userId, noReplays.id)).status, 200);
  const onQ = await A.client.req('PUT', `/api/v1/projects/${Q.id}/members/${X.userId}/custom-role`, { customRoleId: noFlags.id });
  assert.equal(onQ.status, 200, onQ.text);
  const projects = (await X.client.req('GET', '/api/v1/projects')).json as { id: string; role: string; restriction: { id: string; capabilities: string[] } | null }[];
  const p = projects.find((x) => x.id === P.id)!; const qq = projects.find((x) => x.id === Q.id)!;
  assert.equal(p.restriction?.id, noReplays.id);
  assert.ok(!p.restriction!.capabilities.includes('view_replays') && p.restriction!.capabilities.includes('manage_flags'));
  assert.equal(qq.restriction?.id, noFlags.id);
  assert.ok(qq.restriction!.capabilities.includes('view_replays') && !qq.restriction!.capabilities.includes('manage_flags'));
  const orgs = (await X.client.req('GET', '/api/v1/organizations')).json as { id: string; restriction: { id: string } | null }[];
  assert.equal(orgs.find((o) => o.id === A.orgId)?.restriction?.id, noReplays.id);
  // The guard agrees with the lists.
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 403);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${Q.id}/sessions`)).status, 200);
  const refused = await X.client.req('POST', `/api/v1/projects/${Q.id}/flags`, { key: `k-${randomUUID().slice(0, 6)}`, name: 'K', environment: 'dev' });
  assert.equal(refused.json.capability, 'manage_flags', refused.text);
  const own = await X.client.req('POST', `/api/v1/projects/${P.id}/flags`, { key: `k-${randomUUID().slice(0, 6)}`, name: 'K', environment: 'dev' }); // production flags need an admin
  assert.notEqual(own.status, 403, own.text);
  // Members lists show the assignment.
  const ms = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/members`)).json as { userId: string; customRoleId: string | null }[];
  assert.equal(ms.find((m) => m.userId === X.userId)?.customRoleId, noReplays.id);
  const pm = (await A.client.req('GET', `/api/v1/projects/${Q.id}/members`)).json as { userId: string; customRoleId: string | null }[];
  assert.equal(pm.find((m) => m.userId === X.userId)?.customRoleId, noFlags.id);
  // A built-in role replaces the custom one (core routes), on the project and on the organization.
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${Q.id}/members/${X.userId}`, { role: 'member' })).status, 200);
  assert.equal((await A.client.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${X.userId}`, { role: 'member' })).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
  assert.deepEqual((await q('SELECT custom_role_id FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0], { custom_role_id: null });
});

test('API keys and MCP tools act within the custom role of the member who created the key', async () => {
  const X = await member('admin', 'keys');
  const noFlags = await createRole('admin', ['manage_flags', 'view_replays']);
  assert.equal((await assign(X.userId, noFlags.id)).status, 200);
  const key = await X.client.req('POST', `/api/v1/projects/${P.id}/api-keys`, { name: 'agent', scopes: ['read', 'write'] });
  assert.equal(key.status, 201, key.text);
  const k = new Client(h.base, { authorization: `Bearer ${key.json.secret}`, accept: 'application/json, text/event-stream' });
  const sessions = await k.req('GET', `/api/v1/projects/${P.id}/sessions`);
  assert.equal(sessions.status, 403, sessions.text);
  assert.equal(sessions.json.error, 'capability_required');
  assert.match(sessions.json.message, /This API key acts for a member whose role/);
  assert.equal((await k.req('POST', `/api/v1/projects/${P.id}/flags`, { key: `k-${randomUUID().slice(0, 6)}`, name: 'K' })).status, 403);
  assert.equal((await k.req('GET', `/api/v1/projects/${P.id}/flags`)).status, 200);
  assert.notEqual((await k.req('POST', `/api/v1/projects/${P.id}/dashboards`, { name: 'D' })).status, 403, 'what the role kept works');
  // MCP: the flag write tools disappear, the rest stays.
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${P.id}/mcp`, { mcpEnabled: true, mcpWrite: true, mcpTools: ['list_flags', 'toggle_flag', 'create_flag', 'create_dashboard'] })).status, 200);
  const list = await k.req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual((list.json.result.tools as { name: string }[]).map((t) => t.name).sort(), ['create_dashboard', 'list_flags']);
  const call = await k.req('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'toggle_flag', arguments: { key: 'x', active: true } } });
  assert.ok(call.json.error || call.json.result?.isError, 'a hidden tool cannot be called');
  // Lifting the restriction gives the key its scopes back; a role without manage_project revokes the keys its holder created.
  assert.equal((await assign(X.userId, null)).status, 200);
  assert.equal((await k.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
  const noProject = await createRole('admin', ['manage_project']);
  assert.equal((await assign(X.userId, noProject.id)).status, 200);
  assert.equal((await k.req('GET', `/api/v1/projects/${P.id}/flags`)).status, 401, 'revoked');
});

test('revocation: share links of a member who loses view_replays, invitations of a member who gets any custom role', async () => {
  const X = await member('admin', 'revoke');
  const link = await X.client.req('POST', `/api/v1/projects/${P.id}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const inv = await X.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `r-${randomUUID()}@e2e.test`, role: 'member' });
  assert.equal(inv.status, 201, inv.text);
  const sdk = new Client(h.base);
  assert.equal((await sdk.req('GET', `/api/v1/share/${link.json.token}`)).status, 200);
  assert.equal((await assign(X.userId, (await createRole('admin', ['view_replays'])).id)).status, 200);
  assert.equal((await sdk.req('GET', `/api/v1/share/${link.json.token}`)).status, 404, 'link revoked');
  assert.equal((await q('SELECT count(*)::int AS n FROM invitations WHERE id = $1', [inv.json.id])).rows[0].n, 0, 'invitation deleted');
  const audit = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/audit`)).json as { action: string; target: string; metadata: { revoked?: { shareLinks: number; invitations: number } } }[];
  const entry = audit.find((a) => a.action === 'member.custom_role' && a.target === X.userId);
  assert.deepEqual([entry?.metadata.revoked?.shareLinks, entry?.metadata.revoked?.invitations], [1, 1]);
});

test('editing a role applies at once: removing a capability, and lowering the base, which the memberships follow', async () => {
  const X = await member('admin', 'edit');
  const role = await createRole('admin', []);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
  assert.equal((await A.client.req('PATCH', `${roles(A)}/${role.id}`, { removed: ['view_replays'] })).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 403);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/api-keys`)).status, 200, 'still an admin');
  assert.equal((await A.client.req('PATCH', `${roles(A)}/${role.id}`, { baseRole: 'member' })).status, 200);
  assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/api-keys`)).status, 403);
  assert.equal((await q('SELECT role FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0].role, 'member');
});

test('deleting a role in use asks for a replacement; members move to a built-in or another custom role', async () => {
  const X = await member('member', 'del-x'); const Y = await member('member', 'del-y');
  const role = await createRole('member', ['view_replays']);
  const other = await createRole('viewer', ['export_data']);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${Q.id}/members/${Y.userId}/custom-role`, { customRoleId: role.id })).status, 200);
  const inUse = await A.client.req('DELETE', `${roles(A)}/${role.id}`);
  assert.equal(inUse.status, 409, inUse.text);
  assert.deepEqual([inUse.json.error, inUse.json.members, inUse.json.projects], ['role_in_use', 1, 1]);
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=owner`)).status, 400);
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=${role.id}`)).status, 400, 'not itself');
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=${randomUUID()}`)).status, 404);
  const listed = (await A.client.req('GET', roles(A))).json.roles as { id: string; members: number; projects: number }[];
  assert.deepEqual([listed.find((r) => r.id === role.id)?.members, listed.find((r) => r.id === role.id)?.projects], [1, 1], 'nothing moved by the refusals');
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=${other.id}`)).status, 204);
  assert.equal((await q('SELECT role, custom_role_id FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0].custom_role_id, other.id);
  assert.deepEqual((await q('SELECT role::text, custom_role_id FROM project_members WHERE user_id = $1 AND project_id = $2', [Y.userId, Q.id])).rows[0], { role: 'viewer', custom_role_id: other.id });
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${other.id}?replaceWith=member`)).status, 204);
  assert.deepEqual((await q('SELECT role::text, custom_role_id FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0], { role: 'member', custom_role_id: null });
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${other.id}`)).status, 404, 'already gone');
  const unused = await createRole('viewer', []);
  assert.equal((await A.client.req('DELETE', `${roles(A)}/${unused.id}`)).status, 204, 'an unused role goes without a replacement');
});

test('concurrent assignment and deletion of the same role never leave a member pointing to a deleted role', async () => {
  const X = await member('member', 'race');
  for (let i = 0; i < 5; i++) {
    const role = await createRole('member', ['view_replays']);
    const [a, d] = await Promise.all([assign(X.userId, role.id), A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=member`)]);
    assert.ok([200, 404].includes(a.status), `assign ${a.status} ${a.text}`);
    assert.equal(d.status, 204, d.text);
    const row = (await q('SELECT custom_role_id FROM memberships WHERE user_id = $1 AND organization_id = $2', [X.userId, A.orgId])).rows[0];
    assert.equal(row.custom_role_id, null, 'moved to the replacement or never assigned');
  }
});

test('a lapsed module keeps every restriction; setup is refused (402) but taking roles away and deleting them stay open', async () => {
  const X = await member('member', 'lapse');
  const role = await createRole('member', ['view_replays']);
  const keep = await createRole('member', ['export_data']);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  lapsed = true;
  try {
    assert.equal((await A.client.req('GET', roles(A))).json.moduleActive, false);
    assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 403, 'still restricted');
    assert.equal((await A.client.req('POST', roles(A), { name: 'New', baseRole: 'viewer', removed: [] })).status, 402);
    assert.equal((await A.client.req('PATCH', `${roles(A)}/${role.id}`, { removed: [] })).status, 402, 'no editing either');
    assert.equal((await assign(X.userId, keep.id)).status, 402);
    assert.equal((await A.client.req('PUT', `/api/v1/projects/${P.id}/members/${X.userId}/custom-role`, { customRoleId: keep.id })).status, 402);
    assert.equal((await A.client.req('DELETE', `${roles(A)}/${role.id}?replaceWith=${keep.id}`)).status, 402, 'moving to another custom role is setup');
    assert.equal((await assign(X.userId, null)).status, 200, 'taking the role away stays open');
    assert.equal((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions`)).status, 200);
    assert.equal((await assign(X.userId, role.id)).status, 402);
    assert.equal((await A.client.req('DELETE', `${roles(A)}/${keep.id}?replaceWith=viewer`)).status, 204, 'deleting stays open');
  } finally { lapsed = false; }
});

test('error detail without personal data: stacks stay, the person and the full URL go', async () => {
  const issue = (await q(`INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen, count) VALUES ($1, $2, $3, 'TypeError', now(), now(), 1) RETURNING id`, [P.id, A.orgId, `fp-${randomUUID()}`])).rows[0];
  const fp = (await q('SELECT fingerprint FROM issues WHERE id = $1', [issue.id])).rows[0].fingerprint;
  await q(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id, props) VALUES ($1, $2, $3, '$error', now(), 'alice@example.com', $4)`,
    [uuid7(), P.id, A.orgId, JSON.stringify({ fingerprint: fp, message: 'boom', stack: 'at x (app.js:1:1)', url: 'https://shop.example.com/orders/42?email=alice@example.com' })]);
  const X = await member('member', 'issues');
  assert.equal((await assign(X.userId, (await createRole('member', ['view_personal_data'])).id)).status, 200);
  const mine = await X.client.req('GET', `/api/v1/projects/${P.id}/issues/${issue.id}`);
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual([mine.json.occurrences[0].distinctId, mine.json.occurrences[0].url, mine.json.occurrences[0].message], [null, 'https://shop.example.com/orders/42', 'boom']);
  assert.ok(!mine.text.includes('alice@example.com'));
  const full = await A.client.req('GET', `/api/v1/projects/${P.id}/issues/${issue.id}`);
  assert.equal(full.json.occurrences[0].distinctId, 'alice@example.com', 'unrestricted members see it');
});

test('edition routes: every one declares a capability or @NoCapability(), and matches ee/server/openapi/capabilities.txt (UPDATE_OPENAPI=1 rewrites it)', async () => {
  const all = tenantRoutes(h);
  assert.deepEqual(unclassifiedRoutes(all), [], 'core and edition routes alike');
  // The routes of the edition's own controllers (the core snapshot, apps/server/openapi/capabilities.txt, has the rest).
  // Only the controllers the edition's modules declare: what they import is the core (alerts import the analytics module, SSO the
  // auth module), whose routes are in the core snapshot.
  const controllers = new Set<unknown>();
  for (const m of edition.modules) for (const c of (Reflect.getMetadata('controllers', m) as unknown[] | undefined) ?? []) controllers.add(c);
  const mine = all.filter((r) => controllers.has(r.cls));
  assert.ok(mine.some((r) => r.path.endsWith('/custom-roles')), 'the edition is loaded');
  const text = `${[...new Set(mine.map(snapshotLine))].join('\n')}\n`;
  if (process.env.UPDATE_OPENAPI) { writeFileSync(EE_SNAPSHOT, text); return; }
  assert.equal(text, readFileSync(EE_SNAPSHOT, 'utf8'), 'edition route capabilities changed: review the diff (ee/README.md, "Adding a module"), then run the ee e2e with UPDATE_OPENAPI=1');
});

/** Events and a session carrying personal data, in project P, for the personal-data tests below. */
async function personalFixture() {
  const sid = `ses_${randomUUID()}`, who = `alice-${randomUUID().slice(0, 6)}@example.com`;
  await q(`INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, entry_url) VALUES ($1, $2, $3, $4, now() - interval '1 minute', now(), $5)`,
    [P.id, A.orgId, sid, who, `https://shop.example.com/welcome?email=${who}`]);
  const ev = (name: string, props: object, ago = 30) => q(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id, session_id, props) VALUES ($1, $2, $3, $4, now() - $5::int * interval '1 second', $6, $7, $8)`,
    [uuid7(), P.id, A.orgId, name, ago, who, sid, JSON.stringify(props)]);
  await ev('$pageview', { url: `https://shop.example.com/welcome?email=${who}`, email: who, plan: 'pro', browser: 'Firefox' }, 50);
  await ev('signup', { email: who, plan: 'pro' }, 40);
  await ev('$error', { message: 'boom', fingerprint: `fp-${randomUUID()}`, url: `https://shop.example.com/pay?email=${who}` }, 35);
  await ev('$console', { level: 'log', message: `user ${who} logged in` }, 34);
  await ev('purchase', { email: who, amount: 12 }, 20);
  return { sid, who, ev };
}

test('personal data: without view_personal_data, breakdowns and property filters are refused everywhere they reach the data; aggregates stay', async () => {
  const { who, ev } = await personalFixture();
  const X = await member('member', 'no-pd');
  assert.equal((await assign(X.userId, (await createRole('member', ['view_personal_data'], `no-pd-${randomUUID().slice(0, 4)}`)).id)).status, 200);
  const Y = await member('member', 'keeps-pd');
  assert.equal((await assign(Y.userId, (await createRole('member', ['view_replays'])).id)).status, 200);
  const Z = await member('admin', 'plain-admin'); // a built-in role, no custom role
  const an = (c: Client, type: string, body: object) => c.req('POST', `/api/v1/projects/${P.id}/analytics/${type}`, body);
  const trends = { interval: 'day', series: [{ id: 'A', event: 'signup' }], filters: { lastDays: 2 } };
  const steps = [{ event: '$pageview' }, { event: 'purchase' }];
  const refused: [string, object, string][] = [
    ['trends', { ...trends, breakdown: { property: 'email' } }, 'breakdown'],
    ['trends', { ...trends, filters: { lastDays: 2, properties: [{ key: 'email', op: 'contains', value: 'a' }] } }, 'property_filter'],
    ['trends', { ...trends, series: [{ id: 'A', event: 'signup', properties: [{ key: 'email', op: 'eq', value: who }] }] }, 'property_filter'],
    ['funnel', { steps, breakdown: { property: 'plan' } }, 'breakdown'],
    ['funnel', { steps: [{ event: '$pageview', properties: [{ key: 'email', op: 'eq', value: who }] }, { event: 'purchase' }] }, 'property_filter'],
    ['retention', { startEvent: 'signup', returnEvent: 'purchase', period: 'day', startProperties: [{ key: 'plan', op: 'eq', value: 'pro' }] }, 'property_filter'],
    ['paths', { filters: { lastDays: 2, properties: [{ key: 'email', op: 'set' }] } }, 'property_filter'],
  ];
  for (const [type, body, reason] of refused) {
    const r = await an(X.client, type, body);
    assert.equal(r.status, 403, `${type} ${JSON.stringify(body)} → ${r.status} ${r.text}`);
    assert.deepEqual([r.json.error, r.json.capability, r.json.reason], ['capability_required', 'view_personal_data', reason]);
    assert.match(r.json.message, /does not allow you to view personal data/);
    assert.ok(!r.text.includes(who));
    const kept = await an(Y.client, type, body);
    assert.equal(kept.status, 201, `a role keeping view_personal_data: ${type} ${kept.text}`);
    assert.equal((await an(A.client, type, body)).status, 201, 'the owner');
    assert.equal((await an(Z.client, type, body)).status, 201, 'an admin without a custom role');
  }
  // The goal of an experiment (its estimate, then the experiment itself) is an analysis too.
  const flag = (await A.client.req('POST', `/api/v1/projects/${P.id}/flags`, { key: `pd-${randomUUID().slice(0, 8)}`, variants: [{ key: 'control', weight: 50 }, { key: 'b', weight: 50 }] })).json;
  const filteredGoals = [
    { kind: 'event', event: 'signup', properties: [{ key: 'email', op: 'eq', value: who }] },
    { kind: 'funnel', steps: [{ event: '$pageview', properties: [{ key: 'email', op: 'eq', value: who }] }, { event: 'purchase' }] },
  ];
  const exp = (c: Client, path: string, goal: object) => c.req('POST', `/api/v1/projects/${P.id}/experiments${path}`, { flagId: flag.id, goal, ...(path ? {} : { name: 'pd' }) });
  for (const goal of filteredGoals) {
    for (const path of ['/estimate', '']) {
      const r = await exp(X.client, path, goal);
      assert.deepEqual([r.status, r.json.reason], [403, 'property_filter'], `${path} ${r.text}`);
    }
    assert.equal((await exp(Y.client, '/estimate', goal)).status, 200, 'a role keeping view_personal_data');
  }
  assert.equal((await exp(X.client, '/estimate', { kind: 'event', event: 'signup' })).status, 200);
  const made = await exp(X.client, '', { kind: 'event', event: 'signup' });
  assert.equal(made.status, 201, made.text);
  const edited = await X.client.req('PATCH', `/api/v1/projects/${P.id}/experiments/${made.json.id}`, { goal: filteredGoals[0] });
  assert.deepEqual([edited.status, edited.json.reason], [403, 'property_filter'], edited.text);
  // An empty property list is no filter.
  assert.equal((await an(X.client, 'trends', { ...trends, filters: { lastDays: 2, properties: [] } })).status, 201);
  for (const [type, body] of [['trends', trends], ['funnel', { steps }], ['retention', { startEvent: 'signup', returnEvent: 'purchase', period: 'day' }], ['web', {}], ['lifecycle', { interval: 'day' }]] as const) {
    const r = await an(X.client, type, body);
    assert.equal(r.status, 201, `${type} without personal data still runs: ${r.text}`);
  }
  // Problems met before a drop: the counts and the errors, no request address; a breakdown or a property filter is refused as in the funnel.
  await ev('$network', { method: 'GET', url: `https://shop.example.com/users/${who}`, status: 500 }, 34);
  const drop = { steps: [{ event: '$error' }, { event: 'never' }], step: 2 };
  const [hidden, shown] = [await an(X.client, 'funnel/dropped/errors', drop), await an(A.client, 'funnel/dropped/errors', drop)];
  assert.equal(hidden.status, 201, hidden.text);
  assert.deepEqual([hidden.json.topRequests, hidden.text.includes(who)], [[], false]);
  assert.ok(hidden.json.failedRequests >= 1);
  assert.deepEqual({ ...hidden.json, topRequests: 0 }, { ...shown.json, topRequests: 0 }, 'the same counts for both');
  assert.ok(shown.json.topRequests.length >= 1);
  assert.equal((await an(X.client, 'funnel/dropped', drop)).status, 403, 'the names stay closed');
  assert.equal((await an(X.client, 'funnel/dropped/errors', { ...drop, breakdown: { property: 'plan' }, breakdownValue: 'pro' })).status, 403);
  assert.equal((await an(X.client, 'funnel/dropped/errors', { ...drop, filters: { lastDays: 2, properties: [{ key: 'email', op: 'eq', value: who }] } })).status, 403);
  // Correlation: event items only, and the answer says so; the owner gets the property items.
  const corr = { steps: [{ event: '$pageview' }, { event: 'purchase' }], minUsers: 1 };
  const mine = await an(X.client, 'correlation', corr);
  assert.equal(mine.status, 201, mine.text);
  assert.equal(mine.json.propertiesWithheld, true);
  assert.ok(mine.json.items.every((i: { kind: string }) => i.kind === 'event'));
  assert.ok(!mine.text.includes(who));
  const full = await an(A.client, 'correlation', corr);
  assert.equal(full.json.propertiesWithheld, undefined);
  assert.ok(full.json.items.some((i: { kind: string; value?: string }) => i.kind === 'property' && i.value === who), 'unrestricted members see the property items');
});

test('personal data: dashboard widgets with a breakdown answer a readable refusal per widget, the others still run', async () => {
  await personalFixture();
  const X = await member('viewer', 'pd-dash');
  assert.equal((await assign(X.userId, (await createRole('viewer', ['view_personal_data'])).id)).status, 200);
  const d = await A.client.req('POST', `/api/v1/projects/${P.id}/dashboards`, { name: `pd-${randomUUID().slice(0, 6)}`, widgets: [
    { type: 'trends', title: 'Plain', params: { interval: 'day', series: [{ id: 'A', event: 'signup' }] } },
    { type: 'trends', title: 'By email', params: { interval: 'day', series: [{ id: 'A', event: 'signup' }], breakdown: { property: 'email' } } },
    { type: 'correlation', title: 'Why', params: { steps: [{ event: '$pageview' }, { event: 'purchase' }], minUsers: 1 } },
  ] });
  assert.equal(d.status, 201, d.text);
  const res = await X.client.req('GET', `/api/v1/projects/${P.id}/dashboards/${d.json.id}/results`);
  assert.equal(res.status, 200, res.text);
  const [plain, byEmail, why] = res.json as { result?: unknown; error?: string; code?: string; capability?: string; reason?: string }[];
  assert.ok(plain.result && !plain.error);
  assert.deepEqual([byEmail.code, byEmail.capability, byEmail.reason, byEmail.result], ['capability_required', 'view_personal_data', 'breakdown', undefined]);
  assert.match(byEmail.error!, /a breakdown lists the values of a property/);
  assert.equal((why.result as { propertiesWithheld?: boolean }).propertiesWithheld, true);
  const owner = (await A.client.req('GET', `/api/v1/projects/${P.id}/dashboards/${d.json.id}/results`)).json as { result?: unknown; code?: string }[];
  assert.ok(owner.every((w) => w.result && !w.code), 'the owner sees every widget');
});

test('personal data: sessions keep the replay and the technical timeline, without the user, query strings, raw properties or console output', async () => {
  const { sid, who } = await personalFixture();
  const X = await member('member', 'pd-sessions');
  assert.equal((await assign(X.userId, (await createRole('member', ['view_personal_data'])).id)).status, 200);
  const list = await X.client.req('GET', `/api/v1/projects/${P.id}/sessions?limit=100`);
  assert.equal(list.status, 200, list.text);
  const row = (list.json.items as { id: string; distinctId: string | null; entryUrl: string | null }[]).find((s) => s.id === sid)!;
  assert.deepEqual([row.distinctId, row.entryUrl], [null, 'https://shop.example.com/welcome']);
  assert.ok(!list.text.includes(who));
  const byUser = await X.client.req('GET', `/api/v1/projects/${P.id}/sessions?distinctId=${encodeURIComponent(who)}`);
  assert.deepEqual([byUser.status, byUser.json.reason], [403, 'distinct_id']);
  // The URL filter only sees the address without its query string: it cannot probe the e-mail in it.
  const probe = encodeURIComponent(`email=${who}`);
  assert.equal(((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions?url=${probe}`)).json.items as unknown[]).length, 0);
  assert.ok(((await A.client.req('GET', `/api/v1/projects/${P.id}/sessions?url=${probe}`)).json.items as { id: string }[]).some((s) => s.id === sid), 'the owner still can');
  assert.ok(((await X.client.req('GET', `/api/v1/projects/${P.id}/sessions?url=welcome`)).json.items as { id: string }[]).some((s) => s.id === sid), 'a path still matches');
  const detail = await X.client.req('GET', `/api/v1/projects/${P.id}/sessions/${sid}`);
  assert.equal(detail.status, 200, detail.text);
  assert.ok(!detail.text.includes(who), 'no trace of the user');
  assert.equal(detail.json.session.distinctId, null);
  const ev = (name: string) => (detail.json.events as { name: string; distinctId: unknown; props: Record<string, unknown> }[]).find((e) => e.name === name)!;
  assert.deepEqual(ev('$pageview').props, { url: 'https://shop.example.com/welcome' });
  assert.equal(ev('$error').props['message'], 'boom', 'errors keep their message, as in the issue detail');
  assert.deepEqual(ev('$console').props, { level: 'log' });
  assert.ok((detail.json.events as { distinctId: unknown }[]).every((e) => e.distinctId === null));
  const full = await A.client.req('GET', `/api/v1/projects/${P.id}/sessions/${sid}`);
  assert.equal(full.json.session.distinctId, who, 'unrestricted members see everything');
});

test('personal data: share links, cohort rules on values, API keys and MCP of a restricted member', async () => {
  await personalFixture();
  const X = await member('admin', 'pd-misc');
  const link = await X.client.req('POST', `/api/v1/projects/${P.id}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const role = await createRole('admin', ['view_personal_data']);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  assert.equal((await new Client(h.base).req('GET', `/api/v1/share/${link.json.token}`)).status, 404, 'its share links are revoked: they showed users and raw events');
  const again = await X.client.req('POST', `/api/v1/projects/${P.id}/share-links`, { targetKind: 'project', expiresInDays: 1 });
  assert.deepEqual([again.status, again.json.capability], [403, 'view_personal_data']);
  // Cohorts: a rule on a value is refused, an event rule is fine.
  const person = await X.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: 'p', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'person', key: 'email', op: 'contains', value: 'a' }] } });
  assert.deepEqual([person.status, person.json.reason], [403, 'person_rule'], person.text);
  const withProps = await X.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: 'q', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'signup', days: 7, properties: [{ key: 'email', op: 'eq', value: 'x' }] }] } });
  assert.equal(withProps.status, 403, withProps.text);
  const plain = await X.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: `ok-${randomUUID().slice(0, 4)}`, kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'signup', days: 7 }] } });
  assert.equal(plain.status, 201, plain.text);
  const edit = await X.client.req('PATCH', `/api/v1/projects/${P.id}/cohorts/${plain.json.id}`, { definition: { match: 'any', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] } });
  assert.equal(edit.status, 403, edit.text);
  // A cohort the owner defined on a person trait: the restricted member can rename it (the dashboard sends no rules then), not resend its rules.
  const traits = await A.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: `pro-${randomUUID().slice(0, 4)}`, kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] } });
  assert.equal(traits.status, 201, traits.text);
  assert.equal((await X.client.req('PATCH', `/api/v1/projects/${P.id}/cohorts/${traits.json.id}`, { name: 'Pro customers' })).status, 200);
  const resend = await X.client.req('PATCH', `/api/v1/projects/${P.id}/cohorts/${traits.json.id}`, { definition: { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }, { type: 'event', event: 'signup', days: 7 }] } });
  assert.deepEqual([resend.status, resend.json.reason], [403, 'person_rule'], resend.text);
  // A fixed member list names users: refused at creation and on replacement. Filtering an analysis by a cohort that singles people out
  // (fixed list, rule on values) would tell whether they did something: refused too, a cohort built on events only stays usable.
  const fixed = await X.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: 'f', kind: 'static', distinctIds: ['alice@example.com'] });
  assert.deepEqual([fixed.status, fixed.json.reason], [403, 'static_members'], fixed.text);
  const ownFixed = await A.client.req('POST', `/api/v1/projects/${P.id}/cohorts`, { name: `vip-${randomUUID().slice(0, 4)}`, kind: 'static', distinctIds: ['alice@example.com'] });
  assert.equal(ownFixed.status, 201, ownFixed.text);
  const replace = await X.client.req('PUT', `/api/v1/projects/${P.id}/cohorts/${ownFixed.json.id}/members`, { csv: 'bob@example.com' });
  assert.deepEqual([replace.status, replace.json.reason], [403, 'static_members'], replace.text);
  const byCohort = (c: Client, id: string, key = 'cohortIds') => c.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, { interval: 'day', series: [{ id: 'A', event: 'signup' }], filters: { [key]: [id] } });
  for (const [id, key] of [[ownFixed.json.id, 'cohortIds'], [ownFixed.json.id, 'excludeCohortIds'], [traits.json.id, 'cohortIds']] as const) {
    const r = await byCohort(X.client, id, key);
    assert.deepEqual([r.status, r.json.reason], [403, 'cohort'], `${key} ${r.text}`);
    assert.equal((await byCohort(A.client, id, key)).status, 201, 'the owner');
  }
  assert.equal((await byCohort(X.client, plain.json.id)).status, 201, 'a cohort built on events only');
  // Same rule for the session list: its rows hide who the person is, a named cohort would tell.
  const sessionsOf = (c: Client, id: string, key = 'cohortIds') => c.req('GET', `/api/v1/projects/${P.id}/sessions?${key}=${id}`);
  for (const [id, key] of [[ownFixed.json.id, 'cohortIds'], [ownFixed.json.id, 'excludeCohortIds'], [`${plain.json.id},${traits.json.id}`, 'cohortIds']] as const) {
    const r = await sessionsOf(X.client, id, key);
    assert.deepEqual([r.status, r.json.reason], [403, 'cohort'], `sessions ${key} ${r.text}`);
    assert.equal((await sessionsOf(A.client, id, key)).status, 200);
  }
  assert.equal((await sessionsOf(X.client, plain.json.id)).status, 200);
  // An API key created by this member carries the restriction, over REST and MCP.
  const key = await X.client.req('POST', `/api/v1/projects/${P.id}/api-keys`, { name: 'pd', scopes: ['read'] });
  assert.equal(key.status, 201, key.text);
  const k = new Client(h.base, { authorization: `Bearer ${key.json.secret}`, accept: 'application/json, text/event-stream' });
  const viaKey = await k.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, { interval: 'day', series: [{ id: 'A', event: 'signup' }], breakdown: { property: 'email' } });
  assert.equal(viaKey.status, 403, viaKey.text);
  assert.match(viaKey.json.message, /This API key acts for a member whose role/);
  assert.equal((await k.req('POST', `/api/v1/projects/${P.id}/analytics/trends`, { interval: 'day', series: [{ id: 'A', event: 'signup' }] })).status, 201);
  const d = await A.client.req('POST', `/api/v1/projects/${P.id}/dashboards`, { name: `mcp-${randomUUID().slice(0, 6)}`, widgets: [
    { type: 'trends', title: 'By browser', params: { interval: 'day', series: [{ id: 'A', event: '$pageview' }], breakdown: { property: 'browser' } } },
    { type: 'trends', title: 'Plain', params: { interval: 'day', series: [{ id: 'A', event: '$pageview' }] } },
  ] });
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${P.id}/mcp`, { mcpEnabled: true, mcpWrite: false, mcpTools: ['get_dashboard_results', 'query_trends'] })).status, 200);
  const call = await k.req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_dashboard_results', arguments: { dashboardId: d.json.id } } });
  assert.equal(call.status, 200, call.text);
  const out = JSON.parse(call.json.result.content[0].text) as { widgets: { title: string; error?: string; result?: unknown }[] };
  assert.match(out.widgets.find((w) => w.title === 'By browser')!.error!, /view personal data/);
  assert.ok(out.widgets.find((w) => w.title === 'Plain')!.result);
  // query_trends with a value statistic adds its own property filter internally: not the agent's, so not refused.
  const stat = await k.req('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query_trends', arguments: { interval: 'day', series: [{ event: 'purchase', math: 'sum', property: 'amount' }] } } });
  assert.equal(stat.status, 200, stat.text);
  assert.ok(!stat.json.result.isError, stat.text);
});

test('personal data: an alert cannot filter on a URL or on step properties for a role without view_personal_data; plain rules stay', async () => {
  const X = await member('member', 'pd-alerts');
  const role = await createRole('member', ['view_personal_data']);
  assert.equal((await assign(X.userId, role.id)).status, 200);
  const url = `/api/v1/projects/${P.id}/alerts`;
  const def = { condition: 'above', threshold: 5, window: 'hour' };
  const rule = { ...def, name: 'r', emailUserIds: [] };
  const byUrl = { ...def, metric: 'pageviews', urlContains: 'email=alice' };
  const byStep = { ...def, metric: 'funnel_conversion', funnel: { steps: [{ event: 'a', properties: [{ key: 'email', op: 'eq', value: 'alice@example.com' }] }, { event: 'b' }] } };
  for (const [path, body] of [[`${url}/preview`, byUrl], [url, { ...rule, ...byUrl }], [`${url}/preview`, byStep], [url, { ...rule, ...byStep }]] as const) {
    const r = await X.client.req('POST', path, body);
    assert.deepEqual([r.status, r.json.error, r.json.capability, r.json.reason], [403, 'capability_required', 'view_personal_data', 'property_filter'], `${path} ${r.text}`);
  }
  // Plain rules: every page, a step without properties, an event count. Changing one to a URL filter is refused too.
  const plain = await X.client.req('POST', url, { ...rule, metric: 'pageviews' });
  assert.equal(plain.status, 201, plain.text);
  assert.equal((await X.client.req('POST', url, { ...rule, metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: 'b' }] } })).status, 201);
  assert.equal((await X.client.req('POST', `${url}/preview`, { ...def, metric: 'event_count', eventName: 'signup' })).status, 200);
  const toUrl = await X.client.req('PATCH', `${url}/${plain.json.id}`, { urlContains: '?token=' });
  assert.deepEqual([toUrl.status, toUrl.json.reason], [403, 'property_filter'], toUrl.text);
  assert.equal((await X.client.req('PATCH', `${url}/${plain.json.id}`, { threshold: 9 })).status, 200);
  // The same requests from the owner go through.
  assert.equal((await A.client.req('POST', `${url}/preview`, byUrl)).status, 200);
  assert.equal((await A.client.req('POST', url, { ...rule, ...byStep })).status, 201);
});
