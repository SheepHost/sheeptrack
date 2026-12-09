// Revocation when a member leaves or loses a role: API keys, share links and pending invitations they created.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let p1: { id: string };
let p2: { id: string };

before(async () => {
  h = await start();
  A = await signup(h.base, 'rev-a');
  p1 = (await A.client.req('POST', '/api/v1/projects', { name: 'rev-1' })).json;
  p2 = (await A.client.req('POST', '/api/v1/projects', { name: 'rev-2' })).json;
});
after(() => h?.close());

const org = (path = '') => `/api/v1/organizations/${A.orgId}${path}`;

/** A member of A's organization, who created one thing of each kind in both projects, plus an owner invitation. */
async function seeded(role: 'admin' | 'owner' = 'admin') {
  const X = await signup(h.base, 'rev-x');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)`, [X.userId, A.orgId, role]);
  const q = (sql: string, args: unknown[]) => h.owner.query(sql, args);
  for (const [i, pid] of [p1.id, p2.id].entries()) {
    await q(`INSERT INTO api_keys (project_id, organization_id, name, key_hash, prefix, scopes, created_by) VALUES ($1, $2, $3, $4, 'sk_test', ARRAY['read'], $5)`, [pid, A.orgId, `key-${i + 1}`, `hash-${randomUUID()}`, X.userId]);
    for (const kind of ['project', 'replay']) {
      await q(`INSERT INTO share_links (organization_id, project_id, token_hash, target_kind, target_id, created_by) VALUES ($1, $2, $3, $4, $5, $6)`, [A.orgId, pid, `t-${randomUUID()}`, kind, kind === 'replay' ? 'sess' : null, X.userId]);
    }
  }
  for (const r of role === 'owner' ? ['member', 'owner'] : ['member']) {
    await q(`INSERT INTO invitations (organization_id, email, role, token_hash, expires_at, invited_by) VALUES ($1, $2, $3, $4, now() + interval '1 day', $5)`, [A.orgId, `inv-${randomUUID()}@e2e.test`, r, `i-${randomUUID()}`, X.userId]);
  }
  // Another person's things never move.
  await q(`INSERT INTO api_keys (project_id, organization_id, name, key_hash, prefix, scopes, created_by) VALUES ($1, $2, 'other', $3, 'sk_test', ARRAY['read'], $4)`, [p1.id, A.orgId, `hash-${randomUUID()}`, A.userId]);
  return { X, role };
}

/** [live keys by project, live links by "project:kind", pending invitation roles] of X. */
async function state(userId: string) {
  const keys = await h.owner.query(`SELECT name FROM api_keys WHERE organization_id = $1 AND created_by = $2 AND revoked_at IS NULL ORDER BY name`, [A.orgId, userId]);
  const links = await h.owner.query(`SELECT (CASE WHEN project_id = $3 THEN 'p1' ELSE 'p2' END) || ':' || target_kind AS k FROM share_links WHERE organization_id = $1 AND created_by = $2 AND revoked_at IS NULL ORDER BY 1`, [A.orgId, userId, p1.id]);
  const invs = await h.owner.query(`SELECT role FROM invitations WHERE organization_id = $1 AND invited_by = $2 AND accepted_at IS NULL ORDER BY role`, [A.orgId, userId]);
  return { keys: keys.rows.map((r: any) => r.name), links: links.rows.map((r: any) => r.k), invs: invs.rows.map((r: any) => r.role) };
}
const otherKeyLive = async () => (await h.owner.query(`SELECT 1 FROM api_keys WHERE name = 'other' AND organization_id = $1 AND revoked_at IS NULL AND created_by = $2`, [A.orgId, A.userId])).rowCount! > 0;

test('removing a member revokes their keys and share links and deletes their pending invitations', async () => {
  const { X } = await seeded();
  assert.deepEqual(await state(X.userId), { keys: ['key-1', 'key-2'], links: ['p1:project', 'p1:replay', 'p2:project', 'p2:replay'], invs: ['member'] });
  assert.equal((await A.client.req('DELETE', org(`/members/${X.userId}`))).status, 204);
  assert.deepEqual(await state(X.userId), { keys: [], links: [], invs: [] });
  assert.ok(await otherKeyLive(), 'other people keep their keys');
});

test('demoting an admin to member revokes keys, project links and invitations, keeps replay links', async () => {
  const { X } = await seeded();
  const r = await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'member' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(await state(X.userId), { keys: [], links: ['p1:replay', 'p2:replay'], invs: [] });
  // Demoting further to viewer revokes the rest.
  assert.equal((await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'viewer' })).status, 200);
  assert.deepEqual(await state(X.userId), { keys: [], links: [], invs: [] });
  assert.ok(await otherKeyLive());
});

test('demotion that keeps the right to create revokes nothing; a raise revokes nothing', async () => {
  const { X } = await seeded();
  // admin -> admin (no-op) and admin -> owner
  assert.equal((await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'admin' })).status, 200);
  assert.equal((await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'owner' })).status, 200);
  const before = await state(X.userId);
  assert.equal(before.keys.length, 2);
  assert.equal(before.links.length, 4);
  assert.deepEqual(before.invs, ['member']);
});

test('owner demoted to admin loses owner invitations only', async () => {
  const { X } = await seeded('owner');
  assert.deepEqual((await state(X.userId)).invs, ['owner', 'member']); // enum order
  assert.equal((await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'admin' })).status, 200);
  assert.deepEqual(await state(X.userId), { keys: ['key-1', 'key-2'], links: ['p1:project', 'p1:replay', 'p2:project', 'p2:replay'], invs: ['member'] });
});

test('a per-project role only revokes in that project; removing the override falls back to the org role', async () => {
  const { X } = await seeded();
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${p1.id}/members/${X.userId}`, { role: 'member' })).status, 200);
  assert.deepEqual(await state(X.userId), { keys: ['key-2'], links: ['p1:replay', 'p2:project', 'p2:replay'], invs: ['member'] }, 'only project 1 is touched, invitations are organization-wide');
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${p1.id}/members/${X.userId}`, { role: 'viewer' })).status, 200);
  assert.deepEqual(await state(X.userId), { keys: ['key-2'], links: ['p2:project', 'p2:replay'], invs: ['member'] });
  // Removing the override gives the org role (admin) back; what was revoked stays revoked.
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p1.id}/members/${X.userId}`)).status, 204);
  assert.deepEqual(await state(X.userId), { keys: ['key-2'], links: ['p2:project', 'p2:replay'], invs: ['member'] });
});

test('an admin override in a project keeps its keys when the org role drops; removing the override then revokes them', async () => {
  const { X } = await seeded();
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${p1.id}/members/${X.userId}`, { role: 'admin' })).status, 200);
  assert.equal((await A.client.req('PATCH', org(`/members/${X.userId}`), { role: 'member' })).status, 200);
  assert.deepEqual(await state(X.userId), { keys: ['key-1'], links: ['p1:project', 'p1:replay', 'p2:replay'], invs: [] });
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p1.id}/members/${X.userId}`)).status, 204);
  assert.deepEqual(await state(X.userId), { keys: [], links: ['p1:replay', 'p2:replay'], invs: [] });
});
