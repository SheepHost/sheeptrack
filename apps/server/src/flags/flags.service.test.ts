import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlagsService, FLAGS_PAGE } from './flags.service.js';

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
        const start = q.cursor ? rows.findIndex((r) => r.id === (q.cursor as { id: string }).id) + (q.skip as number) : 0;
        return rows.slice(start, start + (q.take as number));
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
