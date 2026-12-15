// Strict funnels with optional steps: an optional step never changes who reaches the required steps, and it counts as done only when
// it happened in order (after the previous step, before the event matched for the next required step, inside the window).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
const MIN = 60_000;
const T = new Date(Math.floor((Date.now() - 5 * DAY) / DAY) * DAY + 10 * 3600_000); // 10:00:00.000 UTC, 5 days ago
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;
/** Event ids ordered like n (the tie-break of events of the same millisecond). */
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'funnel-optional');
});
after(() => h?.close());

async function setup() {
  const r = await A.client.req('POST', '/api/v1/projects', { name: `fopt-${randomUUID()}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
}
type Ev = { name: string; did: string; ms: number; n?: number; props?: object; session?: string };
let seq = 1000;
async function insert(pid: string, rows: Ev[]) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
     SELECT $1, $2, x.id, x.ts, x.name, x.did, x.sid, 'prod', x.props::jsonb
     FROM unnest($3::uuid[], $4::timestamptz[], $5::text[], $6::text[], $7::text[], $8::text[]) AS x(id, ts, name, did, sid, props)`,
    [pid, A.orgId, rows.map((r) => id(r.n ?? seq++)), rows.map((r) => new Date(T.getTime() + r.ms).toISOString()), rows.map((r) => r.name),
      rows.map((r) => r.did), rows.map((r) => r.session ?? null), rows.map((r) => JSON.stringify(r.props ?? {}))]);
}
const post = async (pid: string, path: string, body: object) => {
  const r = await A.client.req('POST', api(`/analytics/${path}`, pid), body);
  assert.equal(r.status, 201, r.text);
  return r.json;
};
const filters = { dateFrom: new Date(T.getTime() - DAY).toISOString(), dateTo: new Date(T.getTime() + DAY).toISOString() };
const base = { filters, windowSeconds: 3600 };
const steps = (...names: string[]) => names.map((n) => (n.endsWith('?') ? { event: n.slice(0, -1), optional: true } : { event: n }));
const col = (r: any, k: string) => r.groups[0].steps.map((s: any) => s[k]);
const users = (r: any) => r.users.map((u: any) => u.distinctId).sort();

test('strict funnel, one optional step: done in order counts, done out of order is skipped and never makes a user drop', async () => {
  const pid = await setup();
  const ev = (name: string, did: string, min: number, n?: number) => ({ name, did, ms: min * MIN, n });
  await insert(pid, [
    ev('a', 'o1', 0), ev('b', 'o1', 1), ev('c', 'o1', 2),                    // in order
    ev('a', 'o2', 0), ev('c', 'o2', 1), ev('b', 'o2', 2),                    // b after c: skipped, still reaches c
    ev('b', 'o3', 0), ev('a', 'o3', 1), ev('c', 'o3', 2),                    // b before a: skipped
    ev('a', 'o4', 0), ev('c', 'o4', 1), ev('b', 'o4', 2), ev('c', 'o4', 3),  // b after the matched (first) c: skipped
    ev('a', 'o5', 0), ev('b', 'o5', 1),                                      // b done, never reaches c
    ev('a', 'o6', 0), ev('b', 'o6', 120),                                    // b past the one-hour window: skipped
    { name: 'a', did: 'o7', ms: 0, n: 1 }, { name: 'b', did: 'o7', ms: 0, n: 2 }, { name: 'c', did: 'o7', ms: 0, n: 3 }, // one instant, ids in order
    { name: 'a', did: 'o8', ms: 0, n: 11 }, { name: 'c', did: 'o8', ms: 0, n: 12 }, { name: 'b', did: 'o8', ms: 0, n: 13 }, // one instant, b's id after c's
    ev('a', 'o9', 0),                                                        // a alone
    ev('a', 'o10', 0), ev('c', 'o10', 59), ev('b', 'o10', 60), ev('c', 'o10', 61), // the second c is past the window: b is not done
  ]);
  const opt = await post(pid, 'funnel', { ...base, steps: steps('a', 'b?', 'c') });
  assert.deepEqual(col(opt, 'reached'), [10, 10, 7]);
  assert.deepEqual(col(opt, 'count'), [10, 3, 7], 'b done by o1, o5 and o7');
  assert.equal(opt.groups[0].steps[2].dropOff, 3);
  assert.equal(opt.groups[0].steps[1].dropOff, 0);
  assert.equal(opt.groups[0].steps[1].medianSecondsFromFirst, 60, 'b at 1 min, 1 min and 0 s from a');

  // Oracle: the required steps are exactly those of the same funnel without the optional step (who reaches them, and when).
  const plain = await post(pid, 'funnel', { ...base, steps: steps('a', 'c') });
  assert.deepEqual(col(plain, 'reached'), [10, 7]);
  assert.equal(opt.groups[0].steps[2].medianSecondsFromFirst, plain.groups[0].steps[1].medianSecondsFromFirst);
  assert.equal(opt.groups[0].conversionRate, plain.groups[0].conversionRate);

  // Dropped before c: the users who did not reach it, whether they did b or skipped it.
  const dropped = await post(pid, 'funnel/dropped', { ...base, steps: steps('a', 'b?', 'c'), step: 3 });
  assert.deepEqual(users(dropped), ['o5', 'o6', 'o9']);
  // Correlation reads the same chain: success = reached the last step.
  const corr = await post(pid, 'correlation', { ...base, steps: steps('a', 'b?', 'c'), minUsers: 1 });
  assert.deepEqual([corr.successUsers, corr.failureUsers], [7, 3]);

  // Loose order keeps its own rule (unchanged): every required step inside the window, any order, and the optional step counts when it
  // happened at all: before a (o3), after c (o2, o4, o8, o10) or past the window (o6). Only o9 never did b.
  const loose = await post(pid, 'funnel', { ...base, order: 'loose', steps: steps('a', 'b?', 'c') });
  assert.deepEqual(col(loose, 'reached'), [10, 10, 7]);
  assert.deepEqual(col(loose, 'count'), [10, 9, 7]);
});

test('strict funnel, two optional steps in a row: matched in their order, earliest first', async () => {
  const pid = await setup();
  const ev = (name: string, did: string, min: number) => ({ name, did, ms: min * MIN });
  await insert(pid, [
    ev('a', 'p1', 0), ev('c', 'p1', 1), ev('b', 'p1', 2), ev('d', 'p1', 3), // b done, c came before b: skipped
    ev('a', 'p2', 0), ev('b', 'p2', 1), ev('c', 'p2', 2), ev('d', 'p2', 3), // both done
    ev('a', 'p3', 0), ev('d', 'p3', 1), ev('b', 'p3', 2), ev('c', 'p3', 3), // both after d: skipped, d reached
    ev('a', 'p4', 0), ev('c', 'p4', 1), ev('d', 'p4', 2),                   // b skipped, c done
    ev('a', 'p5', 0), ev('b', 'p5', 1), ev('c', 'p5', 2),                   // both done, never reaches d
  ]);
  const r = await post(pid, 'funnel', { ...base, steps: steps('a', 'b?', 'c?', 'd') });
  assert.deepEqual(col(r, 'reached'), [5, 5, 5, 4]);
  assert.deepEqual(col(r, 'count'), [5, 3, 3, 4], 'b: p1, p2, p5; c: p2, p4, p5');
  const plain = await post(pid, 'funnel', { ...base, steps: steps('a', 'd') });
  assert.equal(r.groups[0].steps[3].medianSecondsFromFirst, plain.groups[0].steps[1].medianSecondsFromFirst);
  assert.deepEqual(users(await post(pid, 'funnel/dropped', { ...base, steps: steps('a', 'b?', 'c?', 'd'), step: 4 })), ['p5']);
  // A required step between two optional ones: each optional step is bounded by its own next required step.
  const mixed = await post(pid, 'funnel', { ...base, steps: steps('a', 'b?', 'c', 'd?', 'd') });
  // c reached by p1 (1), p2 (2), p3 (3), p4 (1), p5 (2); the d? step needs a d after c and before a later d, which nobody has.
  assert.deepEqual(col(mixed, 'reached'), [5, 5, 5, 5, 3]);
  assert.deepEqual(col(mixed, 'count'), [5, 3, 5, 0, 3], 'b before the last c: p2, p3, p5 (p1 did b after its only c)');
});

test('strict funnel with an optional step: breakdown groups and the dropped list of one group', async () => {
  const pid = await setup();
  const ev = (name: string, did: string, min: number, props?: object) => ({ name, did, ms: min * MIN, props });
  await insert(pid, [
    ev('a', 'q1', 0, { plan: 'pro' }), ev('c', 'q1', 1), ev('b', 'q1', 2),      // reaches c, b skipped
    ev('a', 'q2', 0, { plan: 'pro' }), ev('b', 'q2', 1),                        // drops before c
    ev('a', 'q3', 0, { plan: 'free' }), ev('b', 'q3', 1), ev('c', 'q3', 2),     // converts with b
    ev('a', 'q4', 0, { plan: 'free' }),                                         // drops
  ]);
  const q = { ...base, steps: steps('a', 'b?', 'c'), breakdown: { property: 'plan' } };
  const r = await post(pid, 'funnel', q);
  const g = (v: string) => r.groups.find((x: any) => x.breakdown === v).steps.map((s: any) => [s.reached, s.count]);
  assert.deepEqual(g('pro'), [[2, 2], [2, 1], [1, 1]]);
  assert.deepEqual(g('free'), [[2, 2], [2, 1], [1, 1]]);
  assert.deepEqual(users(await post(pid, 'funnel/dropped', { ...q, step: 3, breakdownValue: 'pro' })), ['q2']);
  assert.deepEqual(users(await post(pid, 'funnel/dropped', { ...q, step: 3, breakdownValue: 'free' })), ['q4']);
});
