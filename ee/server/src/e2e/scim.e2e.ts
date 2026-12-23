// SCIM 2.0 provisioning (module `scim`): the requests below are shaped like the ones Okta and Microsoft Entra ID document for their SCIM
// clients (Okta "SCIM 2.0" guide, Entra "Tutorial: develop a sample SCIM endpoint" request examples): authentication and tenant isolation,
// user and group life cycle, seats, the last owner, group roles, and what happens without the module.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js';

const PASSWORD = 'correct horse battery';
const SCIM_TYPE = 'application/scim+json';

let h: Harness;
/** Organizations that lost the module. */
const denied = new Set<string>();
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  await grantModules(h, (orgId, key) => key !== 'scim' || !denied.has(orgId));
});
after(() => h?.close());

interface Org { client: Client; email: string; userId: string; orgId: string; domain: string; token: string; base: string }

/** An owner on a fresh domain that the organization has verified (DNS proof forced in the database), with a SCIM token. */
async function org(label: string): Promise<Org> {
  const domain = `${label}-${randomUUID().slice(0, 8)}.example.com`;
  const client = new Client(h.base);
  const email = `owner@${domain}`;
  const r = await client.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `${label}-${randomUUID()}` });
  assert.equal(r.status, 201, r.text);
  const orgId = r.json.currentOrganizationId as string;
  await q(`INSERT INTO org_domains (organization_id, domain, verified_at, verification_token) VALUES ($1, $2, now(), 't')`, [orgId, domain]);
  const t = await client.req('POST', `/api/v1/organizations/${orgId}/scim/tokens`, { name: 'Okta' });
  assert.equal(t.status, 201, t.text);
  return { client, email, userId: r.json.user.id, orgId, domain, token: t.json.token, base: `/scim/v2/${orgId}` };
}

/** A SCIM call as an identity provider makes it: bearer token, `application/scim+json` body. */
async function scim(o: Pick<Org, 'token' | 'base'>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(h.base + o.base + path, {
    method, redirect: 'manual',
    headers: { authorization: `Bearer ${o.token}`, accept: SCIM_TYPE, ...(body !== undefined ? { 'content-type': SCIM_TYPE } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, json, text, headers: res.headers };
}

const isScimError = (r: { status: number; json: any; headers: Headers }, status: number) => {
  assert.equal(r.status, status, JSON.stringify(r.json));
  assert.match(r.headers.get('content-type') ?? '', /^application\/scim\+json/);
  assert.deepEqual(r.json.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
  assert.equal(r.json.status, String(status));
  assert.equal(typeof r.json.detail, 'string');
};

const member = async (o: Org, userId: string) => (await q(`SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2`, [o.orgId, userId])).rows[0]?.role as string | undefined;
const accountOf = async (email: string) => (await q(`SELECT id, session_version, email_verified_at, password_hash FROM users WHERE email=$1`, [email])).rows[0];
const audit = async (o: Org, action: string) => (await q(`SELECT actor, target, metadata FROM audit_log WHERE organization_id=$1 AND action=$2 ORDER BY ts`, [o.orgId, action])).rows;

/** Okta's documented create-user body (password included: Okta always sends one). */
const oktaUser = (email: string, externalId = `00u${randomUUID().slice(0, 12)}`) => ({
  schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: email, name: { givenName: 'Test', familyName: 'User' },
  emails: [{ primary: true, value: email, type: 'work' }], displayName: 'Test User', locale: 'en-US', externalId, groups: [], password: '1mz050nq', active: true,
});

/** Entra's documented create-user body: userName is not an e-mail, the address is in emails. */
const entraUser = (domain: string) => {
  const id = randomUUID();
  return {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'],
    externalId: randomUUID(), userName: `Test_User_${id}`, active: true,
    emails: [{ primary: true, type: 'work', value: `Test_User_${id.slice(0, 8)}@${domain}` }],
    meta: { resourceType: 'User' }, name: { formatted: 'givenName familyName', familyName: 'familyName', givenName: 'givenName' }, roles: [],
  };
};

test('tokens: owner only, shown once, stored hashed; admins read; viewers, other organizations and API keys are refused', async () => {
  const A = await org('scim-tok');
  const B = await signup(h.base, 'scim-tok-b');
  const api = `/api/v1/organizations/${A.orgId}/scim`;
  assert.match(A.token, /^stscim_[A-Za-z0-9_-]{43}$/);
  const row = (await q(`SELECT token_hash, prefix, created_by FROM scim_tokens WHERE organization_id=$1`, [A.orgId])).rows[0];
  assert.notEqual(row.token_hash, A.token);
  assert.ok(A.token.startsWith(row.prefix) && row.prefix.length < 15);
  assert.equal(row.created_by, A.userId);
  const get = await A.client.req('GET', api);
  assert.equal(get.status, 200);
  assert.ok(!get.text.includes(A.token), 'the secret is never shown again');
  assert.equal(get.json.baseUrl.endsWith(`/scim/v2/${A.orgId}`), true);
  assert.equal(get.json.moduleActive, true);
  assert.equal(get.json.tokens.length, 1);
  assert.equal(get.json.defaultRole, 'member');
  assert.equal(get.json.activity[0].action, 'scim.token.create');

  assert.equal((await B.client.req('GET', api)).status, 404, 'another organization');
  assert.equal((await B.client.req('POST', `${api}/tokens`, { name: 'x' })).status, 404);
  // An admin reads but cannot create or revoke; a viewer cannot even read.
  const admin = await signup(h.base, 'scim-admin');
  const viewer = await signup(h.base, 'scim-viewer');
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'admin'), ($3, $2, 'viewer')`, [admin.userId, A.orgId, viewer.userId]);
  assert.equal((await admin.client.req('GET', api)).status, 200);
  assert.equal((await admin.client.req('POST', `${api}/tokens`, { name: 'x' })).status, 403);
  assert.equal((await admin.client.req('DELETE', `${api}/tokens/${get.json.tokens[0].id}`)).status, 403);
  assert.equal((await viewer.client.req('GET', api)).status, 403);
  assert.equal((await A.client.req('POST', `${api}/tokens`, { name: '' })).status, 400);
  assert.equal((await A.client.req('POST', `${api}/tokens`, { name: 'x'.repeat(81) })).status, 400);
  for (let i = 0; i < 9; i++) assert.equal((await A.client.req('POST', `${api}/tokens`, { name: `t${i}` })).status, 201);
  assert.equal((await A.client.req('POST', `${api}/tokens`, { name: 'eleventh' })).status, 409, 'at most 10 active tokens');
  assert.equal((await A.client.req('DELETE', `${api}/tokens/${randomUUID()}`)).status, 404);
});

test('authentication: missing, wrong, revoked and foreign tokens, API keys and session cookies are all refused in the SCIM format', async () => {
  const A = await org('scim-auth');
  const B = await org('scim-auth-b');
  const ok = await scim(A, 'GET', '/Users');
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.headers.get('content-type') ?? '', /^application\/scim\+json/);
  isScimError(await scim({ ...A, token: '' }, 'GET', '/Users'), 401);
  isScimError(await scim({ ...A, token: 'stscim_' + 'x'.repeat(43) }, 'GET', '/Users'), 401);
  isScimError(await scim({ token: B.token, base: A.base }, 'GET', '/Users'), 401);
  isScimError(await scim({ token: A.token, base: '/scim/v2/not-a-uuid' }, 'GET', '/Users'), 401);
  isScimError(await scim({ token: A.token, base: `/scim/v2/${randomUUID()}` }, 'GET', '/Users'), 401);
  // The dashboard's credentials do not open SCIM, and a SCIM token does not open the REST API.
  const project = (await A.client.req('POST', '/api/v1/projects', { name: 'scim-site' })).json;
  const key = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'k', scopes: ['read', 'write'] })).json.secret as string;
  isScimError(await scim({ ...A, token: key }, 'GET', '/Users'), 401);
  const cookie = [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const viaCookie = await fetch(`${h.base}${A.base}/Users`, { headers: { cookie } });
  assert.equal(viaCookie.status, 401);
  const rest = await fetch(`${h.base}/api/v1/me`, { headers: { authorization: `Bearer ${A.token}` } });
  assert.equal(rest.status, 401, 'a SCIM token is not an API key');
  // Writes through SCIM need no CSRF token (there is no cookie), and a cookie with a forged CSRF header still does not authenticate.
  const forged = await fetch(`${h.base}${A.base}/Users`, { method: 'POST', headers: { cookie, 'x-csrf-token': A.client.cookies.get('st_csrf')!, 'content-type': SCIM_TYPE }, body: JSON.stringify(oktaUser(`x@${A.domain}`)) });
  assert.equal(forged.status, 401);
  assert.equal((await q(`SELECT 1 FROM scim_users WHERE organization_id=$1`, [A.orgId])).rowCount, 0);

  // Revoked: refused at once.
  const tokens = (await A.client.req('GET', `/api/v1/organizations/${A.orgId}/scim`)).json.tokens;
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/scim/tokens/${tokens[0].id}`)).status, 204);
  isScimError(await scim(A, 'GET', '/Users'), 401);
  assert.equal((await A.client.req('GET', `/api/v1/organizations/${A.orgId}/scim`)).json.tokens.length, 0);
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/scim/tokens/${tokens[0].id}`)).status, 404, 'already revoked');
  assert.equal((await audit(A, 'scim.token.revoke')).length, 1);
  // last_used_at is recorded.
  assert.ok((await q(`SELECT last_used_at FROM scim_tokens WHERE id=$1`, [tokens[0].id])).rows[0].last_used_at);
  // Discovery endpoints answer with the token.
  const spc = await scim(B, 'GET', '/ServiceProviderConfig');
  assert.equal(spc.status, 200);
  assert.equal(spc.json.patch.supported, true);
  assert.equal(spc.json.bulk.supported, false);
  assert.equal((await scim(B, 'GET', '/ResourceTypes')).json.totalResults, 2);
  assert.equal((await scim(B, 'GET', '/Schemas/urn:ietf:params:scim:schemas:core:2.0:User')).json.name, 'User');
  isScimError(await scim(B, 'GET', '/Schemas/urn:nope'), 404);
  // A body that is not JSON gets a SCIM error too.
  const garbage = await scim(B, 'POST', '/Users', '{"userName": ');
  isScimError(garbage, 400);
  assert.equal(garbage.json.scimType, 'invalidSyntax');
});

test('Okta: look up, create (account and membership), duplicate 409, get, replace, deactivate (access ends, sessions and data kept), reactivate', async () => {
  const A = await org('scim-okta');
  const email = `test.user-${randomUUID().slice(0, 6)}@${A.domain}`;
  const look = await scim(A, 'GET', `/Users?filter=${encodeURIComponent(`userName eq "${email}"`)}&startIndex=1&count=100`);
  assert.equal(look.status, 200);
  assert.deepEqual(look.json, { schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });

  const created = await scim(A, 'POST', '/Users', oktaUser(email, '00ujl29u0le5T6Aj10h7'));
  assert.equal(created.status, 201, created.text);
  assert.match(created.headers.get('content-type') ?? '', /^application\/scim\+json/);
  const id = created.json.id as string;
  assert.equal(created.headers.get('location'), `${created.json.meta.location}`);
  assert.ok(created.json.meta.location.endsWith(`/scim/v2/${A.orgId}/Users/${id}`));
  assert.equal(created.json.userName, email);
  assert.equal(created.json.externalId, '00ujl29u0le5T6Aj10h7');
  assert.equal(created.json.active, true);
  assert.deepEqual(created.json.name, { givenName: 'Test', familyName: 'User' });
  assert.equal(created.json.password, undefined, 'never stored nor returned');
  assert.ok(!(await q(`SELECT attributes::text AS a FROM scim_users WHERE id=$1`, [id])).rows[0].a.includes('1mz050nq'));
  const account = await accountOf(email);
  assert.ok(account, 'the account was created');
  assert.equal(account.password_hash, null, 'they sign in through the organization SSO');
  assert.ok(account.email_verified_at);
  assert.equal((await q(`SELECT name FROM users WHERE id=$1`, [account.id])).rows[0].name, 'Test User');
  assert.equal(await member(A, account.id), 'member');
  const [entry] = await audit(A, 'scim.user.create');
  assert.match(entry.actor, /^scim:/);
  assert.equal(entry.target, account.id);
  assert.equal(entry.metadata.accountCreated, true);

  // Same user again (Okta retries, or an import): 409 uniqueness, nothing duplicated. userName is case-insensitive.
  const dup = await scim(A, 'POST', '/Users', oktaUser(email.toUpperCase()));
  isScimError(dup, 409);
  assert.equal(dup.json.scimType, 'uniqueness');
  assert.equal((await q(`SELECT count(*)::int AS n FROM scim_users WHERE organization_id=$1`, [A.orgId])).rows[0].n, 1);
  // Two creations at the same moment: one wins, the other is a 409.
  const twin = `twin-${randomUUID().slice(0, 6)}@${A.domain}`;
  const both = await Promise.all([scim(A, 'POST', '/Users', oktaUser(twin)), scim(A, 'POST', '/Users', oktaUser(twin))]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], both.map((r) => r.text).join(' / '));

  const found = await scim(A, 'GET', `/Users?filter=${encodeURIComponent(`userName eq "${email}"`)}&startIndex=1&count=100`);
  assert.equal(found.json.totalResults, 1);
  assert.equal(found.json.Resources[0].id, id);
  assert.equal((await scim(A, 'GET', `/Users/${id}`)).json.userName, email);
  isScimError(await scim(A, 'GET', `/Users/${randomUUID()}`), 404);
  isScimError(await scim(A, 'GET', '/Users/not-a-uuid'), 404);

  // PUT replaces the whole user (Okta updates profiles this way).
  const put = await scim(A, 'PUT', `/Users/${id}`, { ...oktaUser(email, '00ujl29u0le5T6Aj10h7'), id, name: { givenName: 'Tess', familyName: 'User' }, displayName: 'Tess User' });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.name.givenName, 'Tess');
  assert.equal(put.json.locale, 'en-US');
  assert.equal((await q(`SELECT name FROM users WHERE id=$1`, [account.id])).rows[0].name, 'Test User', 'the shared account is not renamed');

  // The person signs in (a session, as SSO would give) and has a project key; deactivation ends both, keeps their data.
  await q(`UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id=$1) WHERE id=$2`, [A.userId, account.id]);
  const person = new Client(h.base);
  assert.equal((await person.req('POST', '/api/v1/auth/login', { email, password: PASSWORD })).status, 200);
  assert.equal((await person.req('GET', '/api/v1/me')).status, 200);
  const comment = await q(`INSERT INTO audit_log (organization_id, actor, action) VALUES ($1, $2, 'test.made-by-them') RETURNING id`, [A.orgId, `user:${account.id}`]);
  const deactivated = await scim(A, 'PATCH', `/Users/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] });
  assert.equal(deactivated.status, 200, deactivated.text);
  assert.equal(deactivated.json.active, false);
  assert.equal(await member(A, account.id), undefined, 'membership removed');
  assert.equal((await person.req('GET', `/api/v1/organizations/${A.orgId}/members`)).status, 404, 'no access to the organization any more');
  assert.equal((await person.req('GET', '/api/v1/me')).status, 200, 'not signed out: the session may serve other organizations');
  assert.equal((await accountOf(email)).session_version, account.session_version, 'sessions untouched');
  assert.ok(await accountOf(email), 'account kept');
  assert.equal((await q(`SELECT 1 FROM audit_log WHERE id=$1`, [comment.rows[0].id])).rowCount, 1, 'what they made is kept');
  assert.equal((await audit(A, 'scim.user.deactivate')).length, 1);
  // Deactivated users are still there for the IdP (it reactivates them by id), and filterable.
  assert.equal((await scim(A, 'GET', `/Users/${id}`)).json.active, false);
  assert.equal((await scim(A, 'GET', `/Users?filter=${encodeURIComponent('active eq false')}`)).json.totalResults, 1);
  // Deactivating again changes nothing.
  assert.equal((await scim(A, 'PATCH', `/Users/${id}`, { Operations: [{ op: 'replace', value: { active: false } }] })).status, 200);
  assert.equal((await accountOf(email)).session_version, account.session_version);

  const back = await scim(A, 'PATCH', `/Users/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: true } }] });
  assert.equal(back.status, 200);
  assert.equal(await member(A, account.id), 'member', 'member again');
  assert.equal((await audit(A, 'scim.user.reactivate')).length, 1);
});

test('Entra: test connection, create with a non-e-mail userName, PATCH variants with capitalized ops, "False" string, delete', async () => {
  const A = await org('scim-entra');
  // "Test Connection" looks up a user that does not exist.
  const probe = await scim(A, 'GET', `/Users?filter=${encodeURIComponent(`userName eq "${randomUUID()}"`)}`);
  assert.equal(probe.status, 200);
  assert.equal(probe.json.totalResults, 0);
  const none = await scim(A, 'GET', `/Users?filter=${encodeURIComponent('userName eq "non-existent user"')}`);
  assert.deepEqual(none.json.Resources, []);

  const body = entraUser(A.domain);
  const created = await scim(A, 'POST', '/Users', body);
  assert.equal(created.status, 201, created.text);
  const id = created.json.id as string;
  const address = body.emails[0].value.toLowerCase();
  const account = await accountOf(address);
  assert.equal(await member(A, account.id), 'member');
  assert.deepEqual(created.json.schemas, ['urn:ietf:params:scim:schemas:core:2.0:User']);
  assert.equal(created.json.meta.resourceType, 'User');
  isScimError(await scim(A, 'POST', '/Users', body), 409);
  // Entra matches on externalId too.
  assert.equal((await scim(A, 'GET', `/Users?filter=${encodeURIComponent(`externalId eq "${body.externalId}"`)}`)).json.Resources[0].id, id);
  assert.equal((await scim(A, 'GET', `/Users?filter=${encodeURIComponent(`emails[type eq "work"].value eq "${address}"`)}`)).status, 400, 'unsupported filters are a 400');
  isScimError(await scim(A, 'GET', `/Users?filter=${encodeURIComponent('displayName sw "a"')}`), 400);

  const patched = await scim(A, 'PATCH', `/Users/${id}`, {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
    Operations: [
      { op: 'Replace', path: 'emails[type eq "work"].value', value: `updated-${address}` },
      { op: 'Replace', path: 'name.familyName', value: 'updatedFamilyName' },
      { op: 'Add', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'Sales' },
    ],
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.emails[0].value, `updated-${address}`);
  assert.equal(patched.json.name.familyName, 'updatedFamilyName');
  assert.equal(patched.json['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'].department, 'Sales');
  assert.ok(patched.json.schemas.includes('urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'));
  assert.equal((await q(`SELECT email FROM users WHERE id=$1`, [account.id])).rows[0].email, address, 'the account e-mail never changes through SCIM');
  const renamed = await scim(A, 'PATCH', `/Users/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Replace', path: 'userName', value: `${body.userName}-renamed` }] });
  assert.equal(renamed.json.userName, `${body.userName}-renamed`);
  isScimError(await scim(A, 'PATCH', `/Users/${id}`, { Operations: [{ op: 'Replace', path: 'active', value: 'maybe' }] }), 400);
  isScimError(await scim(A, 'PATCH', `/Users/${id}`, { Operations: [] }), 400);

  // Older Entra apps send the boolean as a string.
  const off = await scim(A, 'PATCH', `/Users/${id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
  assert.equal(off.status, 200);
  assert.equal(off.json.active, false);
  assert.equal(await member(A, account.id), undefined);
  const on = await scim(A, 'PATCH', `/Users/${id}`, { Operations: [{ op: 'Replace', path: 'active', value: true }] });
  assert.equal(on.json.active, true);
  assert.equal(await member(A, account.id), 'member');

  const del = await scim(A, 'DELETE', `/Users/${id}`);
  assert.equal(del.status, 204);
  assert.equal(await member(A, account.id), undefined);
  assert.ok(await accountOf(address), 'the account is kept');
  isScimError(await scim(A, 'GET', `/Users/${id}`), 404);
  isScimError(await scim(A, 'DELETE', `/Users/${id}`), 404);
  assert.equal((await audit(A, 'scim.user.delete')).length, 1);
  // Provisioned again later: a new SCIM user linked to the same account.
  const again = await scim(A, 'POST', '/Users', { ...body, userName: `${body.userName}-2` });
  assert.equal(again.status, 201, again.text);
  assert.equal(await member(A, account.id), 'member');
  assert.equal((await audit(A, 'scim.user.create')).at(-1).metadata.accountCreated, false);
});

test('an account on the domain whose e-mail was never verified is not linked: someone else may have opened it', async () => {
  const A = await org('scim-unverified');
  const email = `squatter-${randomUUID().slice(0, 6)}@${A.domain}`;
  const squatter = new Client(h.base);
  assert.equal((await squatter.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `sq-${randomUUID()}` })).status, 201);
  await q(`UPDATE users SET email_verified_at = NULL WHERE email = $1`, [email]);
  const refused = await scim(A, 'POST', '/Users', oktaUser(email));
  isScimError(refused, 409);
  assert.match(refused.json.detail, /never verified/);
  const account = await accountOf(email);
  assert.equal(await member(A, account.id), undefined, 'no membership for the unproven account');
  assert.equal((await q(`SELECT count(*)::int AS n FROM scim_users WHERE organization_id=$1`, [A.orgId])).rows[0].n, 0, 'nothing half-created');
  // Once the owner of the address has proven it, the identity provider's retry links the account.
  await q(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [account.id]);
  const linked = await scim(A, 'POST', '/Users', oktaUser(email));
  assert.equal(linked.status, 201, linked.text);
  assert.equal(await member(A, account.id), 'member');
});

test('which addresses: a verified domain of the organization, or someone already a member; an inactive creation takes no seat', async () => {
  const A = await org('scim-dom');
  const outsider = await signup(h.base, 'scim-outsider'); // e2e.test is not a domain of A
  const refused = await scim(A, 'POST', '/Users', oktaUser(outsider.email));
  isScimError(refused, 400);
  assert.match(refused.json.detail, /not verified/);
  assert.equal(await member(A, outsider.userId), undefined, 'no membership in A for an address A does not own');
  const noMail = await scim(A, 'POST', '/Users', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'just-a-name', active: true });
  isScimError(noMail, 400);
  assert.match(noMail.json.detail, /e-mail/);
  // Already a member on another domain: linked, role kept.
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'admin')`, [outsider.userId, A.orgId]);
  const linked = await scim(A, 'POST', '/Users', oktaUser(outsider.email));
  assert.equal(linked.status, 201, linked.text);
  assert.equal(await member(A, outsider.userId), 'admin', 'an existing role is kept when there is no group mapping');
  assert.equal((await audit(A, 'scim.user.create')).at(-1).metadata.existingMember, true);
  // The same account cannot be provisioned twice under two userNames.
  const twice = await scim(A, 'POST', '/Users', { ...oktaUser(`other-${randomUUID().slice(0, 4)}`), emails: [{ value: outsider.email, primary: true }] });
  isScimError(twice, 409);
  // Created inactive: SCIM user only, no membership.
  const sleeper = `sleeper-${randomUUID().slice(0, 6)}@${A.domain}`;
  const inactive = await scim(A, 'POST', '/Users', { ...oktaUser(sleeper), active: false });
  assert.equal(inactive.status, 201);
  assert.equal(await member(A, (await accountOf(sleeper)).id), undefined);
  // Someone already a member, linked inactive: the identity provider says no access, so the membership ends.
  const carol = await signup(h.base, 'scim-carol');
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [carol.userId, A.orgId]);
  const carolScim = await scim(A, 'POST', '/Users', { ...oktaUser(carol.email), active: false });
  assert.equal(carolScim.status, 201, carolScim.text);
  assert.equal(await member(A, carol.userId), undefined, 'an inactive link does not leave the membership in place');
  assert.equal((await audit(A, 'scim.user.create')).at(-1).metadata.membershipRemoved, true);
  // Added back by hand while inactive: the next "inactive" from the identity provider, or a delete, ends it again.
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [carol.userId, A.orgId]);
  const again = await scim(A, 'PATCH', `/Users/${carolScim.json.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] });
  assert.equal(again.status, 200, again.text);
  assert.equal(await member(A, carol.userId), undefined);
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [carol.userId, A.orgId]);
  assert.equal((await scim(A, 'DELETE', `/Users/${carolScim.json.id}`)).status, 204);
  assert.equal(await member(A, carol.userId), undefined);
});

test('seats: provisioning a member beyond the Enterprise seats is refused with a clear SCIM error; reactivation too', async () => {
  const { EntitlementsService } = await import('@sheeptrack/server/billing/entitlements.service.js');
  const ent = h.app.get(EntitlementsService, { strict: false });
  Object.defineProperty(ent, 'hosted', { get: () => true, configurable: true });
  try {
    const A = await org('scim-seat');
    await q(`UPDATE organizations SET billing_status='active', billing_plan='enterprise', billing_seats=3 WHERE id=$1`, [A.orgId]);
    const u1 = await scim(A, 'POST', '/Users', oktaUser(`one-${randomUUID().slice(0, 6)}@${A.domain}`));
    assert.equal(u1.status, 201);
    const u2 = await scim(A, 'POST', '/Users', oktaUser(`two-${randomUUID().slice(0, 6)}@${A.domain}`));
    assert.equal(u2.status, 201, 'owner + 2 = 3 seats');
    const third = `three-${randomUUID().slice(0, 6)}@${A.domain}`;
    const full = await scim(A, 'POST', '/Users', oktaUser(third));
    isScimError(full, 402);
    assert.match(full.json.detail, /All 3 paid seats/);
    assert.match(full.json.detail, /Organization > Plan/);
    assert.equal(await accountOf(third), undefined, 'nothing created: no account, no SCIM user');
    assert.equal((await q(`SELECT 1 FROM scim_users WHERE user_name=$1`, [third])).rowCount, 0);
    // Deactivating frees a seat; reactivating needs one again.
    assert.equal((await scim(A, 'PATCH', `/Users/${u1.json.id}`, { Operations: [{ op: 'replace', value: { active: false } }] })).json.active, false);
    assert.equal((await scim(A, 'POST', '/Users', oktaUser(third))).status, 201, 'the freed seat is taken');
    const back = await scim(A, 'PATCH', `/Users/${u1.json.id}`, { Operations: [{ op: 'replace', value: { active: true } }] });
    isScimError(back, 402);
    assert.equal((await scim(A, 'GET', `/Users/${u1.json.id}`)).json.active, false, 'still inactive');
    await q(`UPDATE organizations SET billing_seats=4 WHERE id=$1`, [A.orgId]);
    assert.equal((await scim(A, 'PATCH', `/Users/${u1.json.id}`, { Operations: [{ op: 'replace', value: { active: true } }] })).json.active, true);
    // Two creations racing for the last seat: one gets it.
    await q(`UPDATE organizations SET billing_seats=5 WHERE id=$1`, [A.orgId]);
    const race = await Promise.all([1, 2].map((n) => scim(A, 'POST', '/Users', oktaUser(`race${n}-${randomUUID().slice(0, 6)}@${A.domain}`))));
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 402]);
  } finally {
    delete (ent as unknown as Record<string, unknown>).hosted;
  }
});

test('last owner: SCIM never deactivates or deletes the only owner; another owner can go', async () => {
  const A = await org('scim-owner');
  const me = await scim(A, 'POST', '/Users', oktaUser(A.email));
  assert.equal(me.status, 201, me.text);
  assert.equal(await member(A, A.userId), 'owner', 'linked, still owner');
  const off = await scim(A, 'PATCH', `/Users/${me.json.id}`, { Operations: [{ op: 'replace', value: { active: false } }] });
  isScimError(off, 403);
  assert.match(off.json.detail, /last owner/);
  assert.equal(await member(A, A.userId), 'owner');
  assert.equal((await scim(A, 'GET', `/Users/${me.json.id}`)).json.active, true, 'nothing changed');
  isScimError(await scim(A, 'DELETE', `/Users/${me.json.id}`), 403);
  assert.equal((await A.client.req('GET', '/api/v1/me')).status, 200, 'the owner is not signed out');
  // With a second owner, the first one can be deprovisioned.
  const co = `co-${randomUUID().slice(0, 6)}@${A.domain}`;
  const coUser = await scim(A, 'POST', '/Users', oktaUser(co));
  await q(`UPDATE memberships SET role='owner' WHERE organization_id=$1 AND user_id=$2`, [A.orgId, (await accountOf(co)).id]);
  assert.equal((await scim(A, 'DELETE', `/Users/${me.json.id}`)).status, 204);
  assert.equal(await member(A, A.userId), undefined);
  // Now the co-owner is the last one.
  isScimError(await scim(A, 'PATCH', `/Users/${coUser.json.id}`, { Operations: [{ op: 'Replace', path: 'active', value: false }] }), 403);
});

test('groups: Okta and Entra shapes, members, roles from the mapping, owners untouched, delete', async () => {
  const A = await org('scim-grp');
  const api = `/api/v1/organizations/${A.orgId}/scim`;
  const users = await Promise.all(['ann', 'bob', 'cat'].map(async (n) => {
    const r = await scim(A, 'POST', '/Users', oktaUser(`${n}-${randomUUID().slice(0, 6)}@${A.domain}`));
    assert.equal(r.status, 201, r.text);
    return { id: r.json.id as string, userId: (await accountOf(r.json.userName)).id as string };
  }));
  const [ann, bob, cat] = users;
  const ownerLink = await scim(A, 'POST', '/Users', oktaUser(A.email));

  // Okta: create, then look up by displayName.
  const eng = await scim(A, 'POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'Engineering', members: [] });
  assert.equal(eng.status, 201, eng.text);
  assert.deepEqual(eng.json.members, []);
  isScimError(await scim(A, 'POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'engineering', members: [] }), 409);
  const found = await scim(A, 'GET', `/Groups?filter=${encodeURIComponent('displayName eq "Engineering"')}&startIndex=1&count=100`);
  assert.equal(found.json.totalResults, 1);
  // Entra: extension schema, externalId, excludedAttributes=members.
  const ops = await scim(A, 'POST', '/Groups', {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group', 'http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group'],
    externalId: randomUUID(), displayName: 'Ops', meta: { resourceType: 'Group' },
  });
  assert.equal(ops.status, 201, ops.text);
  const lean = await scim(A, 'GET', `/Groups?excludedAttributes=members&filter=${encodeURIComponent('displayName eq "Ops"')}`);
  assert.equal(lean.json.Resources[0].members, undefined);
  assert.equal((await scim(A, 'GET', `/Groups/${ops.json.id}?excludedAttributes=members`)).json.members, undefined);

  // Okta adds members (path "members", value array) and removes one by filter, in one PATCH; an unknown id is skipped.
  const add = await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [
    { op: 'add', path: 'members', value: [{ value: ann.id, display: 'ann' }, { value: bob.id, display: 'bob' }, { value: randomUUID() }, { value: ownerLink.json.id }] },
  ] });
  assert.equal(add.status, 204, add.text);
  assert.equal((await scim(A, 'GET', `/Groups/${eng.json.id}`)).json.members.length, 3);
  assert.equal((await audit(A, 'scim.group.update')).at(-1).metadata.ignoredMembers, 1);
  // Entra's membership check.
  const has = await scim(A, 'GET', `/Groups?excludedAttributes=members&filter=${encodeURIComponent(`id eq "${eng.json.id}" and members[value eq "${ann.id}"]`)}`);
  assert.equal(has.json.totalResults, 1);
  assert.deepEqual((await scim(A, 'GET', `/Users/${ann.id}`)).json.groups.map((g: { display: string }) => g.display), ['Engineering']);
  // No group has a role yet: roles are not touched.
  assert.equal(await member(A, ann.userId), 'member');

  // The owner maps Engineering to admin: its members become admins, the owner stays owner.
  assert.equal((await A.client.req('PATCH', `${api}/groups/${eng.json.id}`, { role: 'owner' })).status, 400, 'ownership is never mapped');
  const map = await A.client.req('PATCH', `${api}/groups/${eng.json.id}`, { role: 'admin' });
  assert.equal(map.status, 200, map.text);
  assert.equal(await member(A, ann.userId), 'admin');
  assert.equal(await member(A, bob.userId), 'admin');
  assert.equal(await member(A, A.userId), 'owner');
  // Someone in no group with a role now gets the default role.
  assert.equal(await member(A, cat.userId), 'member');
  assert.equal((await A.client.req('PATCH', `${api}/settings`, { defaultRole: 'viewer' })).status, 200);
  assert.equal(await member(A, cat.userId), 'viewer');
  assert.equal((await A.client.req('PATCH', `${api}/settings`, { defaultRole: 'owner' })).status, 400);

  // A demotion revokes what the old role allowed: bob had an API key as admin.
  const project = (await A.client.req('POST', '/api/v1/projects', { name: 'grp-site' })).json;
  const keyId = (await q(`INSERT INTO api_keys (project_id, organization_id, name, key_hash, prefix, scopes, created_by) VALUES ($1, $2, 'k', $3, 'sk_x', '{read}', $4) RETURNING id`, [project.id, A.orgId, randomUUID(), bob.userId])).rows[0].id;
  // Entra removes a member with a value array.
  const rm = await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Remove', path: 'members', value: [{ $ref: null, value: bob.id }] }] });
  assert.equal(rm.status, 204, rm.text);
  assert.equal(await member(A, bob.userId), 'viewer', 'back to the default role');
  assert.ok((await q(`SELECT revoked_at FROM api_keys WHERE id=$1`, [keyId])).rows[0].revoked_at, 'the admin-only key is revoked');
  assert.equal((await audit(A, 'scim.user.role')).filter((r) => r.target === bob.userId).at(-1).metadata.to, 'viewer');
  // Okta removes by filter; Entra renames.
  assert.equal((await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { Operations: [{ op: 'remove', path: `members[value eq "${ann.id}"]` }] })).status, 204);
  assert.equal(await member(A, ann.userId), 'viewer');
  assert.equal((await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { Operations: [{ op: 'Replace', path: 'displayName', value: 'Engineering 2' }] })).status, 204);
  assert.equal((await scim(A, 'GET', `/Groups/${eng.json.id}`)).json.displayName, 'Engineering 2');
  isScimError(await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { Operations: [{ op: 'Replace', path: 'displayName', value: 'ops' }] }), 409);

  // Highest role wins across groups; Okta's PUT replaces the members.
  await A.client.req('PATCH', `${api}/groups/${ops.json.id}`, { role: 'member' });
  const put = await scim(A, 'PUT', `/Groups/${ops.json.id}`, { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], id: ops.json.id, displayName: 'Ops', members: [{ value: ann.id }, { value: cat.id }] });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.members.length, 2);
  assert.equal(await member(A, ann.userId), 'member');
  await scim(A, 'PATCH', `/Groups/${eng.json.id}`, { Operations: [{ op: 'add', path: 'members', value: [{ value: ann.id }] }] });
  assert.equal(await member(A, ann.userId), 'admin', 'admin (Engineering) beats member (Ops)');
  // Okta's "replace members".
  assert.equal((await scim(A, 'PATCH', `/Groups/${ops.json.id}`, { Operations: [{ op: 'replace', path: 'members', value: [{ value: cat.id }] }] })).status, 204);
  assert.deepEqual((await scim(A, 'GET', `/Groups/${ops.json.id}`)).json.members.map((m: { value: string }) => m.value), [cat.id]);

  // Deleting a group with a role recomputes its members.
  assert.equal((await scim(A, 'DELETE', `/Groups/${eng.json.id}`)).status, 204);
  assert.equal(await member(A, ann.userId), 'viewer');
  isScimError(await scim(A, 'GET', `/Groups/${eng.json.id}`), 404);
  // Unmapping the last group gives roles back to SheepTrack: nothing changes any more on group events.
  await A.client.req('PATCH', `${api}/groups/${ops.json.id}`, { role: null });
  await A.client.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${cat.userId}`, { role: 'admin' });
  await scim(A, 'PATCH', `/Groups/${ops.json.id}`, { Operations: [{ op: 'remove', path: `members[value eq "${cat.id}"]` }] });
  assert.equal(await member(A, cat.userId), 'admin');

  // The dashboard view: groups with their role and size, activity with the token's name.
  const view = (await A.client.req('GET', api)).json;
  assert.deepEqual(view.groups.map((g: { displayName: string; role: string | null; members: number }) => [g.displayName, g.role, g.members]), [['Ops', null, 0]]);
  assert.equal(view.users.active, 4);
  assert.ok(view.activity.some((a: { action: string; by: { kind: string; name: string } }) => a.action === 'scim.group.delete' && a.by.kind === 'token' && a.by.name === 'Okta'));
  assert.ok(view.activity.some((a: { action: string; by: { kind: string; name: string } }) => a.action === 'scim.group.map' && a.by.name === A.email));
  // Paging over users.
  const page = await scim(A, 'GET', '/Users?startIndex=2&count=2');
  assert.equal(page.json.totalResults, 4);
  assert.equal(page.json.startIndex, 2);
  assert.equal(page.json.itemsPerPage, 2);
  const totals = await scim(A, 'GET', '/Users?count=0');
  assert.equal(totals.json.totalResults, 4);
  assert.deepEqual(totals.json.Resources, []);
});

test('RLS: SCIM rows are invisible without the organization context', async () => {
  const A = await org('scim-rls');
  await scim(A, 'POST', '/Users', oktaUser(`r-${randomUUID().slice(0, 6)}@${A.domain}`));
  const { PrismaService } = await import('@sheeptrack/server/core/prisma.service.js');
  const prisma = h.app.get(PrismaService, { strict: false });
  assert.equal(await prisma.scimToken.count(), 0, 'no app.org_id: nothing');
  assert.equal(await prisma.scimUser.count(), 0);
  const B = await signup(h.base, 'scim-rls-b');
  assert.equal(await prisma.withOrg(B.orgId, (tx) => tx.scimUser.count({ where: { organizationId: A.orgId } })), 0);
  assert.equal(await prisma.withOrg(A.orgId, (tx) => tx.scimUser.count()), 1);
});

test('without the module: SCIM answers 402 in the SCIM format, members stay; tokens can still be revoked; it all comes back with the module', async () => {
  const A = await org('scim-mod');
  const api = `/api/v1/organizations/${A.orgId}/scim`;
  const u = await scim(A, 'POST', '/Users', oktaUser(`kept-${randomUUID().slice(0, 6)}@${A.domain}`));
  const userId = (await accountOf(u.json.userName)).id;
  const g = await scim(A, 'POST', '/Groups', { displayName: 'G', members: [] });
  denied.add(A.orgId);
  try {
    const r = await scim(A, 'GET', '/Users');
    isScimError(r, 402);
    assert.match(r.json.detail, /not part of the plan/);
    isScimError(await scim(A, 'PATCH', `/Users/${u.json.id}`, { Operations: [{ op: 'replace', value: { active: false } }] }), 402);
    assert.equal(await member(A, userId), 'member', 'existing members keep their access');
    const view = await A.client.req('GET', api);
    assert.equal(view.status, 200);
    assert.equal(view.json.moduleActive, false);
    const created = await A.client.req('POST', `${api}/tokens`, { name: 'x' });
    assert.equal(created.status, 402);
    assert.equal(created.json.error, 'module_required');
    assert.equal(created.json.module, 'scim');
    assert.equal((await A.client.req('PATCH', `${api}/groups/${g.json.id}`, { role: 'admin' })).status, 402);
    assert.equal((await A.client.req('PATCH', `${api}/settings`, { defaultRole: 'viewer' })).status, 402);
    // An unknown token still gets a 401, not a 402 (the module state is not told to strangers).
    isScimError(await scim({ ...A, token: 'stscim_' + 'y'.repeat(43) }, 'GET', '/Users'), 401);
  } finally { denied.delete(A.orgId); }
  assert.equal((await scim(A, 'GET', '/Users')).status, 200);
  // Revoking needs no module.
  denied.add(A.orgId);
  try {
    const id = (await A.client.req('GET', api)).json.tokens[0].id;
    assert.equal((await A.client.req('DELETE', `${api}/tokens/${id}`)).status, 204);
  } finally { denied.delete(A.orgId); }
  isScimError(await scim(A, 'GET', '/Users'), 401);
});

test('rate limit: a burst above the per-organization limit gets 429 with Retry-After', async () => {
  const A = await org('scim-rate');
  // Well above the burst of 200: the bucket refills by 20 per second while a slow machine works through them.
  const results = await Promise.all(Array.from({ length: 400 }, () => scim(A, 'GET', '/ServiceProviderConfig')));
  const limited = results.filter((r) => r.status === 429);
  assert.ok(limited.length > 0, 'some requests are limited');
  isScimError(limited[0], 429);
  assert.ok(Number(limited[0].headers.get('retry-after')) >= 1);
  // Another organization is not affected.
  const B = await org('scim-rate-b');
  assert.equal((await scim(B, 'GET', '/ServiceProviderConfig')).status, 200);
});
