import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, decodeFlagCursor, encodeFlagCursor, FlagsService, FLAGS_PAGE } from './flags.service.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const COHORT = '22222222-2222-4222-8222-222222222222';
const FLAG_ID = '33333333-3333-4333-8333-333333333333';
const tenant = { orgId: 'org-1', projectId: PROJECT, role: 'admin' } as never;

const flagRow = (over: Record<string, unknown> = {}) => ({
  id: FLAG_ID, projectId: PROJECT, organizationId: 'org-1', key: 'pro-only', environment: 'dev', name: '', description: '', active: true, rolloutPercent: 100,
  filters: [{ conditions: [{ property: 'plan', operator: 'eq', value: 'pro' }] }], variants: null, payloads: null, serverOnly: false,
  scheduleOn: null, scheduleOff: null, dependsOn: null, version: 1, updatedAt: new Date(0), ...over,
});

interface Fakes { rows?: ReturnType<typeof flagRow>[]; ctx?: { traits: Record<string, unknown>; memberOf: Set<string> }; ctxError?: Error }

/** FlagsService over in-memory fakes: the flag rows, and the person lookup of CohortsService. */
function service(f: Fakes = {}) {
  const rows = f.rows ?? [flagRow()];
  const lookups: unknown[][] = [];
  const queries: Record<string, unknown>[] = [];
  const tx = {
    featureFlag: {
      findFirst: async () => rows[0] ?? null,
      findMany: async (q: Record<string, unknown>) => {
        queries.push(q);
        if (q.select) return rows.map(({ key, active, dependsOn, environment }) => ({ key, active, dependsOn, environment }));
        // Keyset position: (key, environment) strictly after the cursor's, as the real query writes it.
        const or = ((q.where as { AND?: { OR: { key: { gt?: string } | string; environment?: { gt: string } }[] }[] }).AND?.[0]?.OR) ?? null;
        const after = or ? { key: (or[0].key as { gt: string }).gt, env: or[1].environment!.gt } : null;
        const sorted = [...rows].sort((a, b) => a.key.localeCompare(b.key) || a.environment.localeCompare(b.environment));
        return sorted.filter((r) => !after || r.key > after.key || (r.key === after.key && r.environment > after.env)).slice(0, q.take as number);
      },
    },
  };
  const cohorts = {
    flagContext: async (...a: unknown[]) => { lookups.push(a); if (f.ctxError) throw f.ctxError; return f.ctx ?? { traits: {}, memberOf: new Set<string>() }; },
  };
  const svc = new FlagsService({ tenant: (fn: (t: unknown) => unknown) => fn(tx) } as never, {} as never, {} as never, cohorts as never);
  return { svc, lookups, queries };
}

test('evaluate: the stored traits of the person count, like for the SDK (plan=pro in the traits, nothing typed)', async () => {
  const { svc, lookups } = service({ ctx: { traits: { plan: 'pro' }, memberOf: new Set() } });
  assert.equal((await svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' })).enabled, true);
  assert.deepEqual(lookups[0], ['org-1', PROJECT, 'u1', []], 'one lookup, with the org of the request');
  const none = service({ ctx: { traits: {}, memberOf: new Set() } });
  assert.equal((await none.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' })).enabled, false, 'no trait, no match');
});

test('evaluate: stored traits win over typed properties, the typed country is kept, ids and e-mail cannot be forged', async () => {
  const { svc } = service({ ctx: { traits: { plan: 'free' }, memberOf: new Set() } });
  assert.equal((await svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1', properties: { plan: 'pro' } })).enabled, false, 'the trait overrides what is typed');

  const geo = service({ rows: [flagRow({ filters: [{ conditions: [{ property: 'country', operator: 'eq', value: 'FR' }] }] })] });
  assert.equal((await geo.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1', properties: { country: 'FR' } })).enabled, true);
  assert.equal((await geo.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1', properties: { country: 'DE' } })).enabled, false);

  const ids = service({ rows: [flagRow({ filters: [{ conditions: [{ property: 'distinct_id', operator: 'eq', value: 'victim' }] }] })] });
  assert.equal((await ids.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1', properties: { distinct_id: 'victim' } })).enabled, false, 'distinct_id is the evaluated one');
  const mail = service({ rows: [flagRow({ filters: [{ conditions: [{ property: 'email', operator: 'eq', value: 'a@b.c' }] }] })], ctx: { traits: {}, memberOf: new Set() } });
  assert.equal((await mail.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1', properties: { email: 'a@b.c' } })).enabled, false, 'e-mail only comes from the stored traits');
});

test('evaluate: cohorts go through the same lookup, a non-uuid cohort id is "not a member" and never reaches the database', async () => {
  const cohortFlag = flagRow({ filters: [{ conditions: [{ property: '$cohort', operator: 'in', value: [COHORT] }] }] });
  const member = service({ rows: [cohortFlag], ctx: { traits: {}, memberOf: new Set([COHORT]) } });
  assert.equal((await member.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' })).enabled, true);
  assert.deepEqual(member.lookups[0][3], [COHORT]);
  const outsider = service({ rows: [cohortFlag] });
  assert.equal((await outsider.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' })).enabled, false);

  const garbage = service({ rows: [flagRow({ filters: [{ conditions: [{ property: '$cohort', operator: 'in', value: ['not-a-uuid'] }] }] })] });
  assert.equal((await garbage.svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' })).enabled, false);
  assert.deepEqual(garbage.lookups[0][3], []);
});

test('evaluate: a failing lookup is an error, not a silent "not a member"', async () => {
  const cohortFlag = flagRow({ filters: [{ conditions: [{ property: '$cohort', operator: 'nin', value: [COHORT] }] }] });
  const { svc } = service({ rows: [cohortFlag], ctxError: new Error('db down') });
  await assert.rejects(svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'u1' }), /db down/);
});

test('list: pages of `limit` chain through nextCursor without gaps or repeats, the last page has none', async () => {
  const rows = Array.from({ length: 5 }, (_, i) => flagRow({ id: `00000000-0000-4000-8000-00000000000${i}`, key: `f${i}` }));
  const { svc } = service({ rows });
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const r: Awaited<ReturnType<typeof svc.list>> = await svc.list(PROJECT, { limit: 2, cursor });
    seen.push(...r.items.map((x) => x.key));
    cursor = r.nextCursor ?? undefined;
    pages++;
  } while (cursor);
  assert.deepEqual(seen, ['f0', 'f1', 'f2', 'f3', 'f4']);
  assert.equal(pages, 3, '5 flags by 2');
  assert.equal((await svc.list(PROJECT, { limit: 5 })).nextCursor, null, 'exactly one full page: no next page');
  assert.deepEqual(await svc.list(PROJECT, {}).then((r) => [r.items.length, r.nextCursor]), [5, null]);
});

test('list: the page size is capped, one extra row is read to know whether more follow', async () => {
  const { svc, queries } = service();
  await svc.list(PROJECT, {});
  await svc.list(PROJECT, { limit: 100_000 });
  assert.deepEqual(queries.filter((q) => !q.select).map((q) => q.take), [FLAGS_PAGE + 1, FLAGS_PAGE + 1]);
  assert.equal(FLAGS_PAGE, 500);
});

test('list: the flag a cursor came from can be deleted between two pages without losing the next ones', async () => {
  const rows = Array.from({ length: 5 }, (_, i) => flagRow({ id: `00000000-0000-4000-8000-00000000000${i}`, key: `f${i}` }));
  const { svc } = service({ rows });
  const first = await svc.list(PROJECT, { limit: 2 });
  assert.deepEqual(first.items.map((x) => x.key), ['f0', 'f1']);
  assert.ok(first.nextCursor);
  rows.splice(1, 1); // f1, the last flag of page 1 and the one the cursor was taken from, is deleted
  const second = await svc.list(PROJECT, { limit: 2, cursor: first.nextCursor! });
  assert.deepEqual(second.items.map((x) => x.key), ['f2', 'f3'], 'the old id-based cursor answered [] here: no next cursor, truncated: false, flags missing');
  assert.ok(second.nextCursor);
  assert.deepEqual((await svc.list(PROJECT, { limit: 2, cursor: second.nextCursor! })).items.map((x) => x.key), ['f4']);
});

test('list: same key in two environments is one position each, nothing repeated or skipped between them', async () => {
  const rows = [flagRow({ id: '00000000-0000-4000-8000-000000000001', key: 'a', environment: 'dev' }), flagRow({ id: '00000000-0000-4000-8000-000000000002', key: 'a', environment: 'prod' }), flagRow({ id: '00000000-0000-4000-8000-000000000003', key: 'b', environment: 'dev' })];
  const { svc } = service({ rows });
  const p1 = await svc.list(PROJECT, { limit: 1 });
  const p2 = await svc.list(PROJECT, { limit: 1, cursor: p1.nextCursor! });
  const p3 = await svc.list(PROJECT, { limit: 1, cursor: p2.nextCursor! });
  assert.deepEqual([p1, p2, p3].map((p) => p.items.map((x) => `${x.key}/${x.environment}`)), [['a/dev'], ['a/prod'], ['b/dev']]);
  assert.equal(p3.nextCursor, null);
});

test('list: a cursor that is not one is a 400, whatever it looks like', async () => {
  const { svc, queries } = service();
  const good = encodeFlagCursor({ key: 'f', environment: 'dev' });
  assert.deepEqual(decodeFlagCursor(good), { key: 'f', environment: 'dev' });
  const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  for (const bad of ['x', 'not base64 !!', '33333333-3333-4333-8333-333333333333', b64('nope'), b64([]), b64(['k']), b64(['k', 'staging']), b64([1, 'dev']), b64(['', 'dev']), b64(['k'.repeat(101), 'dev']), b64({ key: 'k' }), b64(['k', 'dev', 'x']), `${good}=`, `${good}!`, 'A'.repeat(300)]) {
    await assert.rejects(svc.list(PROJECT, { cursor: bad }), (e: Error & { getStatus?: () => number }) => e.getStatus?.() === 400, bad);
  }
  assert.equal(queries.length, 0, 'a refused cursor never reaches the database');
});

test('evaluate: the preview shares the SDK throttle per distinct id (1 per second, burst 10), per project', async () => {
  const { svc } = service();
  for (let i = 0; i < 10; i++) await svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'victim' });
  await assert.rejects(svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'victim' }), (e: unknown) => e instanceof TooManyRequestsException && e.retryAfter >= 1, 'the 11th probe on one person is refused with a Retry-After');
  assert.equal((await svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'someone-else' })).enabled, false, 'another person is not affected');
  const other = '99999999-9999-4999-8999-999999999999';
  await svc.evaluate(tenant, other, FLAG_ID, { distinctId: 'victim' }); // the bucket is per project: no throw
  await assert.rejects(svc.evaluate(tenant, PROJECT, FLAG_ID, { distinctId: 'victim' }), TooManyRequestsException, 'still refused');
});

test('canonicalJson: the same rules read back from jsonb in another key order are equal, a real change is not', () => {
  const sent = { filters: [{ conditions: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }], rollout_percent: 20 }], n: 1 };
  const stored = { n: 1, filters: [{ rollout_percent: 20, conditions: [{ op: 'eq', key: 'plan', type: 'person', value: 'pro' }] }] };
  assert.equal(canonicalJson(sent), canonicalJson(stored));
  assert.notEqual(canonicalJson(sent), canonicalJson({ ...sent, n: 2 }));
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }), 'array order is meaningful');
  assert.equal(canonicalJson(null), 'null');
  assert.notEqual(canonicalJson({ a: null }), canonicalJson({}));
});
