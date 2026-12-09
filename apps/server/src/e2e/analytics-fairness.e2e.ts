// Analytics slots are shared between organizations through a bounded queue with a wait limit, a query is cancelled when its client leaves,
// and funnel breakdown limits are applied in SQL.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

// One slot, a short wait and a small per-organization queue: read when the app boots (start()).
process.env.ANALYTICS_CONCURRENCY = '1';
process.env.ANALYTICS_QUEUE_WAIT_MS = '3000';
process.env.ANALYTICS_QUEUE_PER_ORG = '2';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
const T = new Date(Math.floor((Date.now() - 5 * DAY) / DAY) * DAY + 10 * 3600_000);
const filters = { dateFrom: new Date(T.getTime() - DAY).toISOString(), dateTo: new Date(T.getTime() + DAY).toISOString() };
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'fair-a');
  B = await signup(h.base, 'fair-b');
});
after(() => h?.close());

async function project(who: typeof A) {
  const r = await who.client.req('POST', '/api/v1/projects', { name: `fair-${randomUUID()}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
}
async function insert(pid: string, org: string, rows: { name: string; did: string; props?: object }[]) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
     SELECT $1, $2, gen_random_uuid(), $3::timestamptz + x.i * interval '1 second', x.name, x.did, 'prod', x.props::jsonb
     FROM unnest($4::int[], $5::text[], $6::text[], $7::text[]) AS x(i, name, did, props)`,
    [pid, org, T.toISOString(), rows.map((_, i) => i), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => JSON.stringify(r.props ?? {}))]);
}

test('funnel breakdown: only the top values leave the database, strict and loose, at the limit and just around it', async () => {
  const pid = await project(A);
  // 60 plans; plan "pNN" has (60 - NN) users that do step 1, so the ranking is known; every user of p00..p02 also does step 2.
  const rows: { name: string; did: string; props?: object }[] = [];
  for (let p = 0; p < 60; p++) {
    const plan = `p${String(p).padStart(2, '0')}`;
    for (let u = 0; u < 60 - p; u++) {
      rows.push({ name: 'fb_a', did: `${plan}-u${u}`, props: { plan } });
      if (p < 3) rows.push({ name: 'fb_b', did: `${plan}-u${u}` });
    }
  }
  await insert(pid, A.orgId, rows);
  for (const order of ['strict', 'loose']) {
    const run = async (limit?: number) => {
      const r = await A.client.req('POST', api('/analytics/funnel', pid), { filters, order, windowSeconds: 3600, steps: [{ event: 'fb_a' }, { event: 'fb_b' }], breakdown: { property: 'plan', ...(limit ? { limit } : {}) } });
      assert.equal(r.status, 201, r.text);
      return r.json.groups as { breakdown: string; steps: { count: number }[] }[];
    };
    const names = (g: { breakdown: string }[]) => g.map((x) => x.breakdown);
    assert.deepEqual(names(await run()), Array.from({ length: 10 }, (_, i) => `p${String(i).padStart(2, '0')}`), `${order}: default 10, most users first`);
    assert.equal((await run(1)).length, 1, `${order}: limit 1`);
    const three = await run(3);
    assert.deepEqual(three.map((g) => [g.breakdown, g.steps[0].count, g.steps[1].count]), [['p00', 60, 60], ['p01', 59, 59], ['p02', 58, 58]], order);
    assert.equal((await run(49)).length, 49, `${order}: just below the maximum`);
    assert.equal((await run(50)).length, 50, `${order}: the maximum`);
    const over = await A.client.req('POST', api('/analytics/funnel', pid), { filters, steps: [{ event: 'fb_a' }, { event: 'fb_b' }], breakdown: { property: 'plan', limit: 51 } });
    assert.equal(over.status, 400, 'above the maximum is refused');
  }
});

test('funnel breakdown: ties on the count are cut by value, fewer values than the limit, and no breakdown at all', async () => {
  const pid = await project(A);
  await insert(pid, A.orgId, ['zz', 'bb', 'aa', 'cc'].flatMap((plan) => [{ name: 'fb_a', did: `${plan}-1`, props: { plan } }, { name: 'fb_a', did: `${plan}-2`, props: { plan } }]));
  const post = async (breakdown?: object) => (await A.client.req('POST', api('/analytics/funnel', pid), { filters, steps: [{ event: 'fb_a' }, { event: 'fb_b' }], ...(breakdown ? { breakdown } : {}) })).json.groups;
  assert.deepEqual((await post({ property: 'plan', limit: 2 })).map((g: any) => g.breakdown), ['aa', 'bb']);
  assert.deepEqual((await post({ property: 'plan', limit: 10 })).map((g: any) => g.breakdown), ['aa', 'bb', 'cc', 'zz']);
  const plain = await post();
  assert.equal(plain.length, 1);
  assert.equal(plain[0].steps[0].count, 8);
  assert.equal((await post({ property: 'nope', limit: 3 })).map((g: any) => g.breakdown).join(), '(none)');
});

/** Holds an exclusive lock on events: every analysis blocks on it, so its slot stays taken. */
async function lockEvents() {
  await h.owner.query('BEGIN');
  await h.owner.query('LOCK TABLE events IN ACCESS EXCLUSIVE MODE');
  return () => h.owner.query('ROLLBACK');
}
/** Backends of this database waiting for a lock (a statement waiting in its parse step shows no query text yet, so the text cannot be matched). */
const blocked = async () => Number((await h.owner.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database() AND pid <> pg_backend_pid()`)).rows[0].n);
const until = async (cond: () => Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await cond()) return true;
  return false;
};
const names = (who: typeof A, pid: string, signal?: AbortSignal) => {
  const c = who.client;
  const headers: Record<string, string> = { cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': c.cookies.get('st_csrf') ?? '' };
  return fetch(h.base + api(`/events/names?dateFrom=${encodeURIComponent(filters.dateFrom)}`, pid), { headers, signal });
};

test('a saturated analytics engine refuses with a clear 429 / 503 instead of piling up, and recovers', async () => {
  const pidA = await project(A), pidB = await project(B);
  const unlock = await lockEvents();
  try {
    const holding = names(A, pidA); // takes the only slot, blocks on the lock
    assert.ok(await until(async () => (await blocked()) === 1), 'the first query reached the database');
    const settle = () => new Promise((r) => setTimeout(r, 500)); // a request takes a moment to pass authentication and reach the queue
    const waiting = [names(A, pidA)]; await settle();
    waiting.push(names(A, pidA)); await settle(); // fills the organization's queue (2)
    const full = await names(A, pidA);
    assert.equal(full.status, 429, 'a third waiting query of the same organization');
    assert.ok(Number(full.headers.get('retry-after')) >= 1);
    assert.match(((await full.json()) as { message: string }).message, /waiting for this organization/);
    const other = names(B, pidB); // another organization still gets its place in the queue
    const t0 = Date.now();
    const late = await waiting[0];
    assert.equal(late.status, 503, 'waited longer than the limit');
    const body = (await late.json()) as { message: string; retryAfter: number };
    assert.match(body.message, /waited too long/);
    assert.ok(Date.now() - t0 < 6000);
    assert.equal((await other).status, 503, 'the other organization waited its turn too, and was told clearly');
    assert.equal((await waiting[1]).status, 503);
    void holding.catch(() => {});
  } finally {
    await unlock();
  }
  // everything released: the slot and the queue are free again
  assert.equal((await names(A, pidA)).status, 200);
  assert.equal((await names(B, pidB)).status, 200);
});

test('a query is cancelled in PostgreSQL when its client goes away, and its slot is freed', async () => {
  const pid = await project(A);
  const unlock = await lockEvents();
  try {
    const ac = new AbortController();
    const req = names(A, pid, ac.signal).catch((e) => e);
    assert.ok(await until(async () => (await blocked()) === 1), 'the query is waiting on the lock');
    ac.abort();
    assert.ok((await req) instanceof Error);
    assert.ok(await until(async () => (await blocked()) === 0, 3000), 'the statement was cancelled on the server');
    // still locked: if the slot had not been freed, this one would wait for it and time out instead of reaching the database
    const next = names(A, pid);
    assert.ok(await until(async () => (await blocked()) === 1, 3000), 'the freed slot went to the next query');
    void next.catch(() => {});
  } finally {
    await unlock();
  }
});

test('a client that leaves while queued never reaches the database', async () => {
  const pid = await project(A);
  const unlock = await lockEvents();
  try {
    const holding = names(A, pid);
    assert.ok(await until(async () => (await blocked()) === 1));
    const ac = new AbortController();
    const queued = names(A, pid, ac.signal).catch((e) => e);
    await new Promise((r) => setTimeout(r, 200));
    ac.abort();
    assert.ok((await queued) instanceof Error);
    void holding.catch(() => {});
  } finally {
    await unlock();
  }
  assert.equal(await until(async () => (await blocked()) === 0), true);
  assert.equal((await names(A, pid)).status, 200, 'nothing is left stuck');
});
