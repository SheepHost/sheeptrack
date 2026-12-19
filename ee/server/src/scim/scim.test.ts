import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFilter } from './scim-filter.js';
import { applyPatch, parsePath, readOps } from './scim-patch.js';
import { ScimError, emailShape, looksLikeEmail, paging, primaryEmail, scimBool } from './scim-protocol.js';
import { groupFields, userDoc, userFields } from './scim-resources.js';
import { defaultRoleMapper } from './scim-roles.js';

const scimErr = (fn: () => unknown, status: number, scimType?: string) =>
  assert.throws(fn, (e: unknown) => e instanceof ScimError && e.scimStatus === status && (scimType === undefined || e.scimType === scimType));

test('filters: what Okta and Entra send, and nothing else', () => {
  assert.deepEqual(parseFilter('userName eq "test.user@okta.local"'), [{ path: 'username', value: 'test.user@okta.local' }]);
  assert.deepEqual(parseFilter('userName eq "Test_User_00aa00aa-bb11"'), [{ path: 'username', value: 'Test_User_00aa00aa-bb11' }]);
  assert.deepEqual(parseFilter('externalId EQ "0a21"'), [{ path: 'externalid', value: '0a21' }]);
  assert.deepEqual(parseFilter('displayName eq "Test SCIMv2"'), [{ path: 'displayname', value: 'Test SCIMv2' }]);
  assert.deepEqual(parseFilter('id eq "g1" and members[value eq "u1"]'), [{ path: 'id', value: 'g1' }, { path: 'members.value', value: 'u1' }]);
  assert.deepEqual(parseFilter('urn:ietf:params:scim:schemas:core:2.0:User:userName eq "a"'), [{ path: 'username', value: 'a' }]);
  assert.deepEqual(parseFilter('userName eq "a \\"quoted\\" \\\\ b"'), [{ path: 'username', value: 'a "quoted" \\ b' }]);
  assert.deepEqual(parseFilter('active eq false'), [{ path: 'active', value: false }]);
  for (const bad of ['', '   ', 'userName', 'userName eq', 'userName co "a"', 'userName eq "a" or userName eq "b"', 'userName eq "open', 'userName eq a', 'members[value eq "x"', 'not (userName eq "a")', 'a eq "b" and', 'x'.repeat(1001)]) {
    scimErr(() => parseFilter(bad), 400, 'invalidFilter');
  }
});

test('paging: 1-based startIndex, count capped, 0 = totals only, garbage refused', () => {
  assert.deepEqual(paging(undefined, undefined), { skip: 0, take: 100, startIndex: 1 });
  assert.deepEqual(paging('1', '100'), { skip: 0, take: 100, startIndex: 1 });
  assert.deepEqual(paging('0', '0'), { skip: 0, take: 0, startIndex: 1 });
  assert.deepEqual(paging('-5', '-1'), { skip: 0, take: 0, startIndex: 1 });
  assert.deepEqual(paging('201', '1000'), { skip: 200, take: 200, startIndex: 201 });
  assert.deepEqual(paging('3', '200'), { skip: 2, take: 200, startIndex: 3 });
  assert.deepEqual(paging('2', '201'), { skip: 1, take: 200, startIndex: 2 });
  scimErr(() => paging('a', '1'), 400, 'invalidValue');
});

test('booleans: true/false, and the "True"/"False" strings of older Entra apps; anything else refused', () => {
  assert.equal(scimBool(false, 'active'), false);
  assert.equal(scimBool('False', 'active'), false);
  assert.equal(scimBool(' TRUE ', 'active'), true);
  for (const bad of ['no', 0, 1, null, '', {}]) scimErr(() => scimBool(bad, 'active'), 400, 'invalidValue');
});

test('primary e-mail: primary entry, then work, then first, then userName; lower case; null when none is an address', () => {
  assert.equal(primaryEmail([{ value: 'B@x.io', type: 'home' }, { value: 'A@x.io', primary: true }], 'u'), 'a@x.io');
  assert.equal(primaryEmail([{ value: 'h@x.io', type: 'home' }, { value: 'w@x.io', type: 'Work' }], 'u'), 'w@x.io');
  assert.equal(primaryEmail([], 'Jane@Acme.com'), 'jane@acme.com');
  assert.equal(primaryEmail(undefined, 'Test_User_1'), null);
  assert.equal(primaryEmail([{ value: 'not-an-email', primary: true }], 'jane@acme.com'), 'jane@acme.com');
  assert.equal(primaryEmail([{ value: 'x@y.io', primary: 'True' }, { value: 'z@y.io' }], 'u'), 'x@y.io');
});

test('user fields: password, id, meta, groups never kept; userName required; active defaults to true', () => {
  const okta = {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'test.user@okta.local', name: { givenName: 'Test', familyName: 'User' },
    emails: [{ primary: true, value: 'test.user@okta.local', type: 'work' }], displayName: 'Test User', locale: 'en-US', externalId: '00ujl29u0le5T6Aj10h7',
    groups: [], password: '1mz050nq', active: true, id: 'x', meta: { resourceType: 'User' },
  };
  const f = userFields(okta);
  assert.equal(f.userName, 'test.user@okta.local');
  assert.equal(f.externalId, '00ujl29u0le5T6Aj10h7');
  assert.equal(f.active, true);
  assert.equal(f.email, 'test.user@okta.local');
  assert.deepEqual(Object.keys(f.attributes).sort(), ['displayName', 'emails', 'locale', 'name']);
  assert.ok(!JSON.stringify(f).includes('1mz050nq'), 'the password is dropped');
  assert.equal(userFields({ userName: 'a@b.co' }).active, true);
  scimErr(() => userFields({ userName: '  ' }), 400, 'invalidValue');
  scimErr(() => userFields({ userName: 5 }), 400, 'invalidValue');
  scimErr(() => userFields({ userName: 'a'.repeat(257) }), 400, 'invalidValue');
  scimErr(() => userFields([]), 400, 'invalidSyntax');
  scimErr(() => userFields({ userName: 'a', active: 'maybe' }), 400, 'invalidValue');
  scimErr(() => userFields({ userName: 'a', big: 'x'.repeat(40_000) }), 400, 'invalidValue');
});

test('PATCH ops: op in any case, path-less value needs an object, remove needs a path', () => {
  assert.deepEqual(readOps({ Operations: [{ op: 'Replace', path: 'active', value: false }] }), [{ op: 'replace', path: 'active', value: false }]);
  scimErr(() => readOps({}), 400, 'invalidSyntax');
  scimErr(() => readOps({ Operations: [] }), 400, 'invalidSyntax');
  scimErr(() => readOps({ Operations: [{ op: 'move' }] }), 400, 'invalidSyntax');
  scimErr(() => readOps({ Operations: Array.from({ length: 1001 }, () => ({ op: 'add' })) }), 400, 'tooMany');
  scimErr(() => applyPatch({}, [{ op: 'remove' }]), 400, 'noTarget');
  scimErr(() => applyPatch({}, [{ op: 'replace', value: 'x' }]), 400, 'invalidValue');
  scimErr(() => parsePath('emails[type eq "work"'), 400);
});

const base = { userName: 'jane@acme.com', active: true, emails: [{ value: 'jane@acme.com', type: 'work', primary: true }], name: { givenName: 'Jane', familyName: 'Doe' } };

test('PATCH users: Okta deactivation (no path, value object) and Entra deactivation (path, "False" string)', () => {
  const okta = applyPatch(base, readOps({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] }));
  assert.equal(userFields(okta).active, false);
  const entra = applyPatch(base, readOps({ Operations: [{ op: 'Replace', path: 'active', value: 'False' }] }));
  assert.equal(userFields(entra).active, false);
  assert.equal(base.active, true, 'the original is not changed');
});

test('PATCH users: Entra multi-valued and sub-attribute replaces, extension attributes, dotted keys in a path-less value', () => {
  const out = applyPatch(base, readOps({ Operations: [
    { op: 'Replace', path: 'emails[type eq "work"].value', value: 'updatedEmail@acme.com' },
    { op: 'Replace', path: 'name.familyName', value: 'updatedFamilyName' },
    { op: 'Replace', path: 'userName', value: 'jane.doe@acme.com' },
    { op: 'Add', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department', value: 'Sales' },
    { op: 'replace', value: { 'name.givenName': 'Janet', displayName: 'Janet D', 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { employeeNumber: '42' } } },
  ] }));
  const f = userFields(out);
  assert.equal(f.userName, 'jane.doe@acme.com');
  assert.equal(f.email, 'updatedemail@acme.com');
  assert.deepEqual(f.attributes.name, { givenName: 'Janet', familyName: 'updatedFamilyName' });
  assert.equal(f.attributes.displayName, 'Janet D');
  assert.deepEqual(f.attributes['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'], { department: 'Sales', employeeNumber: '42' });
});

test('PATCH users: a filtered replace with no matching entry creates it; removes by filter and by attribute; id and meta ignored', () => {
  const noWork = { userName: 'u', emails: [{ value: 'h@x.io', type: 'home' }] };
  const out = applyPatch(noWork, readOps({ Operations: [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'w@x.io' }] }));
  assert.deepEqual(out.emails, [{ value: 'h@x.io', type: 'home' }, { type: 'work', value: 'w@x.io' }]);
  const removed = applyPatch(out, readOps({ Operations: [{ op: 'remove', path: 'emails[type eq "home"]' }, { op: 'remove', path: 'nickName' }] }));
  assert.deepEqual(removed.emails, [{ type: 'work', value: 'w@x.io' }]);
  const same = applyPatch(noWork, readOps({ Operations: [{ op: 'replace', value: { id: 'other', meta: {}, schemas: [] } }, { op: 'replace', path: 'id', value: 'x' }] }));
  assert.deepEqual(same, noWork);
  const ext = applyPatch({ userName: 'u' }, readOps({ Operations: [{ op: 'remove', path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:manager' }] }));
  assert.deepEqual(ext, { userName: 'u' }, 'removing from a missing extension is a no-op');
});

test('PATCH groups: Okta adds by array and removes by filter, Entra removes by value array, replace members, rename', () => {
  const g = { displayName: 'Eng', members: [{ value: 'u1' }, { value: 'u2' }] };
  const okta = applyPatch(g, readOps({ Operations: [
    { op: 'remove', path: 'members[value eq "u1"]' },
    { op: 'add', path: 'members', value: [{ value: 'u3', display: 'c@x.io' }, { value: 'u2' }] },
  ] }));
  assert.deepEqual(groupFields(okta).members, ['u2', 'u3']);
  const entra = applyPatch(g, readOps({ Operations: [{ op: 'Remove', path: 'members', value: [{ $ref: null, value: 'u2' }] }, { op: 'Add', path: 'members', value: [{ $ref: null, value: 'u9' }] }] }));
  assert.deepEqual(groupFields(entra).members, ['u1', 'u9']);
  const replaced = applyPatch(g, readOps({ Operations: [{ op: 'replace', path: 'members', value: [{ value: 'u7' }] }] }));
  assert.deepEqual(groupFields(replaced).members, ['u7']);
  const renamed = applyPatch(g, readOps({ Operations: [{ op: 'replace', value: { id: 'abc', displayName: 'Engineering' } }] }));
  assert.equal(groupFields(renamed).displayName, 'Engineering');
  const entraRename = applyPatch(g, readOps({ Operations: [{ op: 'Replace', path: 'displayName', value: 'Eng 2' }] }));
  assert.equal(groupFields(entraRename).displayName, 'Eng 2');
  const allGone = applyPatch(g, readOps({ Operations: [{ op: 'remove', path: 'members' }] }));
  assert.deepEqual(groupFields(allGone).members, null, 'no members attribute left');
  assert.deepEqual(groupFields({ displayName: 'x', members: [{ value: 'A' }, { value: 'a' }, 'b', { nope: 1 }] }).members, ['a', 'b']);
  assert.throws(() => groupFields({ displayName: 'x', members: 'u1' }));
});

test('PATCH and bodies never reach an object prototype', () => {
  const base = { userName: 'u', active: true };
  for (const path of ['__proto__.polluted', 'constructor.prototype', '__PROTO__', 'name.__proto__', 'urn:x:__proto__:User:polluted', 'emails[__proto__ eq "x"].value']) {
    scimErr(() => applyPatch(base, readOps({ Operations: [{ op: 'replace', path, value: true }] })), 400, 'invalidPath');
  }
  // JSON.parse keeps "__proto__" as an own key: as a path-less key, inside a value, inside an extension object.
  const body = JSON.parse('{"Operations":[{"op":"add","value":{"__proto__":{"polluted":1},"name":{"__proto__":{"polluted":2},"givenName":"G"},'
    + '"urn:ietf:params:scim:schemas:extension:enterprise:2.0:User":{"__proto__":{"polluted":3}}}}]}');
  const out = applyPatch(base, readOps(body));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.deepEqual(out.name, { givenName: 'G' });
  const stored = userFields(JSON.parse('{"userName":"u","__proto__":{"polluted":4},"name":{"__proto__":{"polluted":5},"givenName":"G"}}')).attributes;
  assert.equal(Object.getPrototypeOf(stored), Object.prototype);
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), { name: { givenName: 'G' } });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('userDoc round-trips the stored columns', () => {
  const now = new Date();
  const doc = userDoc({ id: 'i', userName: 'u', externalId: 'e', active: false, attributes: { displayName: 'D' }, createdAt: now, updatedAt: now });
  assert.deepEqual(doc, { displayName: 'D', userName: 'u', externalId: 'e', active: false });
});

test('roles: nothing managed before any group has a role; then highest group role, else the default', () => {
  const r = (groupRoles: ('viewer' | 'member' | 'admin')[], orgMapsRoles: boolean) => defaultRoleMapper.roleFor({ groupRoles, orgMapsRoles, defaultRole: 'viewer', current: 'member' });
  assert.equal(r([], false), null);
  assert.equal(r(['admin'], false), null);
  assert.equal(r([], true), 'viewer');
  assert.equal(r(['member', 'admin', 'viewer'], true), 'admin');
  assert.equal(r(['member'], true), 'member');
});

test('e-mail shape: same answers as the former /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/ on the edge cases', () => {
  const yes = ['a@b.c', 'x.y+z@sub.example.org', 'a@b.c.d', 'a@b..c', 'a@b.c.', 'a@-.-', 'é@ü.fr'];
  const no = ['', '@', 'a@', '@b.c', 'a@b', 'a@b.', 'a@.b', 'a@.', 'a@.b.', 'a@@b.c', 'a@b@c.d', 'a b@c.d', 'a@b.c ', ' a@b.c', 'a@b .c', 'a@b.c\n', 'a@b .c', 'ab.c'];
  for (const s of yes) assert.equal(emailShape(s), true, s);
  for (const s of no) assert.equal(emailShape(s), false, JSON.stringify(s));
  assert.equal(looksLikeEmail(`${'a'.repeat(240)}@example.org`), true);
  assert.equal(looksLikeEmail(`${'a'.repeat(243)}@example.org`), false); // 255 characters
});

test('e-mail shape and filter tokens stay linear on long adversarial input', () => {
  const t0 = performance.now();
  assert.equal(emailShape('a@' + 'a.'.repeat(200_000) + '@'), false);
  assert.equal(emailShape('a@' + 'a'.repeat(400_000)), false);
  assert.equal(emailShape('a@' + '.'.repeat(400_000) + 'a'), true);
  assert.equal(emailShape('@'.repeat(400_000)), false);
  assert.equal(emailShape('a@' + 'a.'.repeat(200_000) + ' '), false);
  // A filter at its 1000-character limit: one long word, one long quoted value full of escapes.
  assert.deepEqual(parseFilter(`${'a'.repeat(990)} eq true`), [{ path: 'a'.repeat(990), value: true }]);
  assert.deepEqual(parseFilter(`a eq "${'\\"'.repeat(495)}"`), [{ path: 'a', value: '"'.repeat(495) }]);
  scimErr(() => parseFilter(`a eq "${'\\'.repeat(990)}`), 400, 'invalidFilter');
  assert.ok(performance.now() - t0 < 1000, `took ${performance.now() - t0} ms`);
});

test('filter tokens: escapes, brackets, white space and unexpected characters', () => {
  assert.deepEqual(parseFilter('a eq "x\\ny\\tz\\q"'), [{ path: 'a', value: 'x\ny\tzq' }]);
  assert.deepEqual(parseFilter('\ta eq\n"b"  and  m[ v  eq  null ]'), [{ path: 'a', value: 'b' }, { path: 'm.v', value: null }]);
  assert.deepEqual(parseFilter('a.b:c$d-e_f eq ""'), [{ path: 'a.b:c$d-e_f', value: '' }]);
  for (const bad of ['a eq "x\\', 'a eq "x', 'a eq "x" and b eq é', 'a ! "b"', 'a eq "b" (', 'a eq "b" and ']) scimErr(() => parseFilter(bad), 400, 'invalidFilter');
});
