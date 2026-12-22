// Dynamic cohorts against the real stack: match all / any, person rules on traits, event rules with their comparison and window.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let pid: string;
const api = (p: string) => `/api/v1/projects/${pid}${p}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'cohorts');
  pid = (await A.client.req('POST', '/api/v1/projects', { name: `cohorts-${randomUUID()}`, timezone: 'UTC' })).json.id;
  const persons: [string, object][] = [
    ['u1', { plan: 'pro', age: 30 }], ['u2', { plan: 'free', age: 17 }], ['u3', { plan: 'pro', age: 50, tag: 'vip' }], ['u4', { plan: 'free' }],
  ];
  for (const [did, traits] of persons) {
    await h.owner.query(`INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen) VALUES ($1, $2, $3, $4::jsonb, now(), now())`, [pid, A.orgId, did, JSON.stringify(traits)]);
  }
  const buy = (did: string, n: number, daysAgo = 1, props: object = {}) => h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), now() - ($4 || ' days')::interval - (g || ' minutes')::interval, 'buy', $3, 'prod', $5::jsonb FROM generate_series(1, $6::int) g`,
    [pid, A.orgId, did, String(daysAgo), JSON.stringify(props), n]);
  await buy('u1', 2); await buy('u2', 1); await buy('u4', 3); await buy('u5', 2); // u5 has events but no person row
  await buy('u2', 5, 40); // an old burst of u2: only a window over 40 days sees it
  await buy('u3', 1, 1, { plan: 'gold' });
});
after(() => h?.close());

const cohort = async (match: 'all' | 'any', rules: object[]) => {
  const c = await A.client.req('POST', api('/cohorts'), { name: `c-${randomUUID()}`, kind: 'dynamic', definition: { match, rules } });
  assert.equal(c.status, 201, c.text);
  const m = await A.client.req('GET', api(`/cohorts/${c.json.id}/members`));
  assert.equal(m.status, 200, m.text);
  assert.equal(m.json.total, m.json.members.length);
  return (m.json.members as string[]).sort();
};
const person = (key: string, op: string, value?: unknown) => ({ type: 'person', key, op, ...(value === undefined ? {} : { value }) });
const did = (countOp: string, count: number, days = 30, extra: object = {}) => ({ type: 'event', event: 'buy', countOp, count, days, ...extra });

test('match all is the intersection of the rules, match any their union, whatever the kinds of rules', async () => {
  const pro = person('plan', 'eq', 'pro');          // u1, u3
  const twice = did('gte', 2);                      // u1, u4, u5
  assert.deepEqual(await cohort('all', [pro]), ['u1', 'u3']);
  assert.deepEqual(await cohort('any', [pro]), ['u1', 'u3']);
  assert.deepEqual(await cohort('all', [pro, twice]), ['u1']);
  assert.deepEqual(await cohort('any', [pro, twice]), ['u1', 'u3', 'u4', 'u5']);
  assert.deepEqual(await cohort('any', [twice, pro]), ['u1', 'u3', 'u4', 'u5'], 'the order of the rules does not matter');
  assert.deepEqual(await cohort('all', [pro, person('age', 'gte', 40)]), ['u3']);
  assert.deepEqual(await cohort('any', [person('age', 'lt', 18), person('tag', 'set')]), ['u2', 'u3']);
  assert.deepEqual(await cohort('all', [pro, person('plan', 'eq', 'free')]), [], 'contradictory rules: nobody');
  assert.deepEqual(await cohort('all', []), [], 'no rule, no member');
  assert.deepEqual(await cohort('any', []), []);
});

test('person rules: every operator reads the traits of the person (numeric comparisons only on numbers)', async () => {
  const q = (...r: object[]) => cohort('all', r);
  assert.deepEqual(await q(person('plan', 'eq', 'free')), ['u2', 'u4']);
  assert.deepEqual(await q(person('plan', 'neq', 'pro')), ['u2', 'u4']);
  assert.deepEqual(await q(person('plan', 'contains', 'RO')), ['u1', 'u3'], 'contains ignores the case');
  assert.deepEqual(await q(person('plan', 'in', ['free', 'gold'])), ['u2', 'u4']);
  assert.deepEqual(await q(person('tag', 'set')), ['u3']);
  assert.deepEqual(await q(person('tag', 'not_set')), ['u1', 'u2', 'u4']);
  assert.deepEqual(await q(person('age', 'gt', 30)), ['u3']);
  assert.deepEqual(await q(person('age', 'gte', 30)), ['u1', 'u3']);
  assert.deepEqual(await q(person('age', 'lt', 30)), ['u2']);
  assert.deepEqual(await q(person('age', 'lte', 30)), ['u1', 'u2']);
  assert.deepEqual(await q(person('plan', 'gt', 1)), [], 'a text trait never satisfies a numeric comparison');
  assert.deepEqual(await q(person('nope', 'eq', 'x')), []);
  assert.deepEqual(await q(person('nope', 'neq', 'x')), ['u1', 'u2', 'u3', 'u4'], 'a missing trait is "not x"');
});

test('event rules: count comparison among the users who did the event, look-back window, property filters, people without a person row', async () => {
  const q = (...r: object[]) => cohort('all', r);
  assert.deepEqual(await q(did('gte', 1)), ['u1', 'u2', 'u3', 'u4', 'u5']);
  assert.deepEqual(await q(did('eq', 1)), ['u2', 'u3']);
  assert.deepEqual(await q(did('lt', 3)), ['u1', 'u2', 'u3', 'u5'], 'lt / lte / eq compare among users who did it at least once');
  assert.deepEqual(await q(did('lte', 1)), ['u2', 'u3']);
  assert.deepEqual(await q(did('gt', 2)), ['u4']);
  assert.deepEqual(await q(did('gte', 3)), ['u4']);
  assert.deepEqual(await q(did('gte', 2, 60)), ['u1', 'u2', 'u4', 'u5'], 'a 60-day window sees the old burst of u2 (6 in all)');
  assert.deepEqual(await q(did('gte', 2, 30)), ['u1', 'u4', 'u5'], 'a 30-day window does not');
  assert.deepEqual(await q(did('gte', 1, 1)), [], 'the events are a day and a few minutes old: just outside a 1-day window');
  assert.deepEqual(await q(did('gte', 1, 2)), ['u1', 'u2', 'u3', 'u4', 'u5'], 'and inside a 2-day one');
  assert.deepEqual(await q(did('gte', 1, 30, { properties: [{ key: 'plan', op: 'eq', value: 'gold' }] })), ['u3'], 'property filter on the counted events');
  assert.deepEqual(await q({ type: 'event', event: 'never-sent', days: 30 }), []);
  assert.deepEqual(await q({ type: 'event', event: 'buy', days: 30 }), ['u1', 'u2', 'u3', 'u4', 'u5'], 'default: at least once');
  // Refusals: the DTO checks the rule shapes.
  const bad = (rule: object) => A.client.req('POST', api('/cohorts'), { name: 'bad', kind: 'dynamic', definition: { match: 'all', rules: [rule] } });
  assert.equal((await bad({ type: 'event', event: 'buy', days: 0 })).status, 400);
  assert.equal((await bad({ type: 'event', event: 'buy', days: 401 })).status, 400);
  assert.equal((await bad({ type: 'event', days: 5 })).status, 400);
  assert.equal((await bad({ type: 'person', key: 'a', op: 'eq' })).status, 400, 'a person rule needs its operand');
  assert.equal((await bad({ type: 'person', key: 'a', op: 'nope', value: 1 })).status, 400);
  assert.equal((await bad({ type: 'event', event: 'buy', days: 5, countOp: 'between' })).status, 400);
});

test('a stored rule that cannot be evaluated (no operand) is a 400 on recompute, not a 500', async () => {
  const id = (await h.owner.query(
    `INSERT INTO cohorts (project_id, organization_id, name, kind, definition) VALUES ($1, $2, 'legacy', 'dynamic', $3::jsonb) RETURNING id`,
    [pid, A.orgId, JSON.stringify({ match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq' }] })])).rows[0].id;
  const r = await A.client.req('POST', api(`/cohorts/${id}/recompute`));
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /needs a string, number or boolean/);
});

test('cohort writes are audited, and a refused update leaves the cohort as it was', async () => {
  const audit = async (action: string, id: string) => (await h.owner.query(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = $2 AND target = $3`, [A.orgId, action, id])).rows;
  const c = (await A.client.req('POST', api('/cohorts'), { name: 'audited', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] } })).json;
  assert.equal((await audit('cohort.create', c.id)).length, 1);
  const members = async () => (await A.client.req('GET', api(`/cohorts/${c.id}/members`))).json.members as string[];
  assert.deepEqual((await members()).sort(), ['u1', 'u3']);
  const upd = await A.client.req('PATCH', api(`/cohorts/${c.id}`), { name: 'audited 2', definition: { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'eq', value: 'free' }] } });
  assert.equal(upd.status, 200, upd.text);
  assert.deepEqual((await members()).sort(), ['u2', 'u4']);
  assert.equal((await audit('cohort.update', c.id)).length, 1);
  // a refused definition (400 from the DTO) changes neither the rules nor the members
  const refused = await A.client.req('PATCH', api(`/cohorts/${c.id}`), { name: 'nope', definition: { match: 'all', rules: [{ type: 'person', key: 'plan', op: 'nope', value: 1 }] } });
  assert.equal(refused.status, 400);
  const after = (await A.client.req('GET', api(`/cohorts/${c.id}`))).json;
  assert.equal(after.name, 'audited 2');
  assert.deepEqual((await members()).sort(), ['u2', 'u4']);
  assert.equal((await A.client.req('POST', api(`/cohorts/${c.id}/recompute`))).status, 201);
  assert.equal((await audit('cohort.recompute', c.id)).length, 1);
  const st = (await A.client.req('POST', api('/cohorts'), { name: 'static', kind: 'static', distinctIds: ['x'] })).json;
  assert.equal((await A.client.req('PUT', api(`/cohorts/${st.id}/members`), { distinctIds: ['x', 'y'] })).status, 200);
  assert.deepEqual((await audit('cohort.members', st.id)).map((r) => r.metadata.count), [2]);
  assert.equal((await A.client.req('DELETE', api(`/cohorts/${c.id}`))).status, 204);
  assert.equal((await audit('cohort.delete', c.id)).length, 1);
});

test('a static cohort takes its documented 100,000 ids; the caller is checked before a large body is read', async () => {
  const ids = Array.from({ length: 100_000 }, (_, i) => `visitor-${String(i).padStart(24, '0')}`); // 3.6 MB of JSON: over the 1 MB of the other routes
  const made = await A.client.req('POST', api('/cohorts'), { name: 'Everyone', kind: 'static', distinctIds: ids });
  assert.equal(made.status, 201, made.text.slice(0, 300));
  const total = async () => (await A.client.req('GET', api(`/cohorts/${made.json.id}/members?limit=1`))).json.total;
  assert.equal(await total(), 100_000);
  const put = await A.client.req('PUT', api(`/cohorts/${made.json.id}/members`), { csv: ['distinct_id', ...ids.slice(0, 60_000)].join('\n') });
  assert.equal(put.status, 200, put.text.slice(0, 300));
  assert.equal(await total(), 60_000);

  const list = api(`/cohorts/${made.json.id}/members`);
  const tooLarge = await A.client.req('PUT', list, { csv: 'x'.repeat(13_000_000) });
  assert.equal(tooLarge.status, 413, tooLarge.text.slice(0, 300));
  assert.equal((await A.client.req('PUT', list, { distinctIds: ['a\u0000b'] })).status, 400, 'text that cannot be stored');
  const notJson = { 'content-type': 'application/json' }, broken = Buffer.from('{"csv": "' + 'x'.repeat(2_000_000));
  assert.equal((await A.client.req('PUT', list, broken, notJson)).status, 400, 'read once the caller is known');
  assert.equal((await new Client(h.base).req('PUT', list, broken, notJson)).status, 401, 'refused before the body is read: it would be a 400');
  assert.equal((await new Client(h.base).req('POST', api('/cohorts'), broken, notJson)).status, 401);
  assert.equal((await A.client.req('PATCH', api(`/cohorts/${made.json.id}`), { name: 'x'.repeat(2_000_000) })).status, 413, 'the other cohort routes keep the 1 MB limit');
  assert.equal(await total(), 60_000, 'nothing refused was stored');
});
