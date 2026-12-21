import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { ExperimentsService } from './experiments.service.js';

const ORG = 'org-1', PROJECT = 'project-1', EXP = 'exp-1', FLAG = 'flag-1';
const flagRow = (variants = ['control', 'a'], filters: unknown[] = [{ conditions: [], rollout_percent: 20, variant: 'a' }]) => ({
  id: FLAG, projectId: PROJECT, key: 'checkout', environment: 'prod', name: '', description: '', active: true, rolloutPercent: 50, version: 4,
  filters, variants: variants.map((key) => ({ key, weight: 50 })), payloads: null, serverOnly: false,
  scheduleOn: null, scheduleOff: null, dependsOn: null,
});

/**
 * ExperimentsService over fakes. `stopsLeft`: how many conditional "running -> stopped" updates succeed (1 = this call is the first stop,
 * 0 = a concurrent stop already committed). `flagNow`: the flag as the transaction re-reads it.
 */
function service(o: { stopsLeft?: number; flagNow?: ReturnType<typeof flagRow> | null; flag?: ReturnType<typeof flagRow> | null; status?: string; goal?: object; results?: object; failingResults?: boolean } = {}) {
  const calls: string[] = [];
  let stopsLeft = o.stopsLeft ?? 1;
  const experiment = { id: EXP, projectId: PROJECT, name: 'xp', status: o.status ?? 'running', startedAt: new Date(0), endedAt: null, flagId: FLAG, flag: o.flag === undefined ? flagRow() : o.flag, goal: o.goal ?? { kind: 'event', event: 'purchase' }, results: o.results ?? null };
  const tx = {
    experiment: {
      findFirst: async () => experiment,
      updateMany: async (a?: { data?: Record<string, unknown> }) => { calls.push('experiment.updateMany'); if (a?.data) goalWrites.push(a.data); return { count: stopsLeft-- > 0 ? 1 : 0 }; },
      delete: async () => { calls.push('experiment.delete'); },
      findUniqueOrThrow: async () => ({ ...experiment, status: 'stopped', results: goalWrites.at(-1)?.results ?? null }),
      update: async (a: { data: { results: Record<string, unknown> } }) => { frozen.push(a.data.results); return { ...experiment, status: 'stopped', results: a.data.results }; },
    },
    featureFlag: {
      findUnique: async () => (o.flagNow === undefined ? flagRow() : o.flagNow),
      updateMany: async (a: { data: { variants: unknown; filters: unknown } }) => { calls.push('featureFlag.updateMany'); written.push(a.data.variants); filtersWritten.push(a.data.filters); return { count: 1 }; },
    },
    featureFlagHistory: { create: async () => { calls.push('history.create'); } },
  };
  const written: unknown[] = [];
  const frozen: Record<string, unknown>[] = [];
  const filtersWritten: unknown[] = [];
  const goalWrites: Record<string, unknown>[] = [];
  const prisma = { withOrg: async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx) };
  const analytics = { scope: async () => ({}), store: { exposureOutcomes: async () => { if (o.failingResults) throw new Error('timeout'); return [{ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'a', exposed: 1000, converted: 150 }]; } } };
  const invalidated: string[] = [];
  const svc = new ExperimentsService(prisma as never, analytics as never, { log: async () => undefined } as never, { invalidate: (p: string) => invalidated.push(p) } as never);
  return { svc, calls, written, invalidated, filtersWritten, goalWrites, frozen };
}

test('stop with ship: the experiment is stopped first, then the flag is written, once', async () => {
  const { svc, calls, written, invalidated } = service();
  const out = await svc.stop(ORG, PROJECT, EXP, { winner: 'a' });
  assert.equal(out.status, 'stopped');
  assert.deepEqual(calls, ['experiment.updateMany', 'featureFlag.updateMany', 'history.create']);
  assert.deepEqual(written, [[{ key: 'control', weight: 0 }, { key: 'a', weight: 100 }]]);
  assert.deepEqual(invalidated, [PROJECT]);
});

test('stop with ship, second concurrent stop: "Not running" and the flag is not touched (it used to fail on the flag version lock)', async () => {
  const { svc, calls, invalidated } = service({ stopsLeft: 0 });
  await assert.rejects(svc.stop(ORG, PROJECT, EXP, { winner: 'a' }), (e: unknown) => e instanceof ConflictException && /Not running/.test(e.message) && !/flag changed/.test(e.message));
  assert.deepEqual(calls, ['experiment.updateMany'], 'the flag is neither read for update nor written');
  assert.deepEqual(invalidated, []);
});

test('stop with ship: the variants of the flag changed since the results were computed: 409, nothing shipped', async () => {
  const { svc, calls, invalidated } = service({ flagNow: flagRow(['control', 'a', 'b']) });
  await assert.rejects(svc.stop(ORG, PROJECT, EXP, { winner: 'a' }), (e: unknown) => e instanceof ConflictException && /variants of the flag changed/.test(e.message));
  assert.ok(!calls.includes('featureFlag.updateMany'), 'the flag is not written');
  assert.deepEqual(invalidated, []);
});

test('stop with ship: same variants in another order is not a change; a deleted flag is a 409', async () => {
  const reordered = service({ flagNow: flagRow(['a', 'control']) });
  await reordered.svc.stop(ORG, PROJECT, EXP, { winner: 'a' });
  assert.deepEqual(reordered.written, [[{ key: 'a', weight: 100 }, { key: 'control', weight: 0 }]], 'the flag keeps its own order');
  await assert.rejects(service({ flagNow: null }).svc.stop(ORG, PROJECT, EXP, { winner: 'a' }), /deleted/);
});

test('stop without winner or with ship: false never writes the flag', async () => {
  for (const d of [{}, { winner: 'a', ship: false }]) {
    const { svc, calls, invalidated } = service();
    await svc.stop(ORG, PROJECT, EXP, d);
    assert.deepEqual(calls, ['experiment.updateMany'], JSON.stringify(d));
    assert.deepEqual(invalidated, []);
  }
});

test('stop with ship: a group at 0 % (an exclusion) keeps its 0 %, the others go to the winner', async () => {
  const flag = flagRow(['control', 'a'], [
    { conditions: [{ type: 'person', key: 'team', op: 'eq', value: 'staff' }], rollout_percent: 0 },
    { conditions: [], rollout_percent: 20, variant: 'control' },
    { conditions: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] },
  ]);
  const { svc, filtersWritten } = service({ flag, flagNow: flag });
  await svc.stop(ORG, PROJECT, EXP, { winner: 'a' });
  assert.deepEqual(filtersWritten, [[
    { conditions: [{ type: 'person', key: 'team', op: 'eq', value: 'staff' }], rollout_percent: 0 },
    { conditions: [] },
    { conditions: [{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }] },
  ]]);
});

test('a running experiment whose flag was deleted can be stopped and deleted', async () => {
  const gone = service({ flag: null });
  const out = await gone.svc.stop(ORG, PROJECT, EXP, {});
  assert.equal(out.status, 'stopped');
  const results = gone.frozen[0] as { analysis: unknown; note: string };
  assert.equal(results.analysis, null);
  assert.equal(results.note, 'Flag deleted');
  await assert.rejects(service({ flag: null }).svc.stop(ORG, PROJECT, EXP, { winner: 'a' }), /no variant to ship/);
  const del = service({ flag: null });
  await del.svc.remove(ORG, PROJECT, EXP);
  assert.ok(del.calls.includes('experiment.delete'));
  await assert.rejects(service().svc.remove(ORG, PROJECT, EXP), /Stop the experiment first/);
});

test('stop: results that cannot be computed do not keep the experiment running, the next read computes and freezes them on the variants of the stop', async () => {
  const { svc, calls, written, frozen } = service({ failingResults: true });
  const out = await svc.stop(ORG, PROJECT, EXP, { winner: 'a' });
  assert.equal(out.status, 'stopped');
  assert.deepEqual(calls, ['experiment.updateMany', 'featureFlag.updateMany', 'history.create'], 'stopped and shipped');
  assert.equal(written.length, 1);
  assert.deepEqual(frozen, []);
  await assert.rejects(service({ status: 'stopped', results: out.results as object, failingResults: true }).svc.results(ORG, PROJECT, EXP), /timeout/);

  const shipped = flagRow();
  shipped.variants = [{ key: 'control', weight: 0 }, { key: 'a', weight: 100 }];
  const later = service({ status: 'stopped', results: out.results as object, flag: shipped });
  const r = await later.svc.results(ORG, PROJECT, EXP) as unknown as { frozen: boolean; winner: string; shipped: boolean; analysis: { sampleRatio: { mismatch: boolean } } };
  assert.deepEqual([r.frozen, r.winner, r.shipped, r.analysis.sampleRatio.mismatch], [true, 'a', true, false], 'checked against 50/50, not the 0/100 of the shipped flag');
  assert.equal(later.frozen.length, 1);
  assert.ok(!('variants' in later.frozen[0]));
});

test('update: a new goal replaces the old one, the settings are kept', async () => {
  const old = { kind: 'funnel', steps: [{ event: 'a' }, { event: 'b' }], windowSeconds: 60, alpha: 0.01, hypothesis: 'h' };
  const s = service({ status: 'draft', goal: old });
  await s.svc.update(ORG, PROJECT, EXP, { goal: { kind: 'event', event: 'buy' }, mde: 0.2 });
  assert.deepEqual(s.goalWrites[0].goal, { kind: 'event', event: 'buy', alpha: 0.01, hypothesis: 'h', mde: 0.2 });
  // no goal in the request: the stored one is untouched apart from the settings
  const t = service({ status: 'draft', goal: old });
  await t.svc.update(ORG, PROJECT, EXP, { alpha: 0.02 });
  assert.deepEqual(t.goalWrites[0].goal, { ...old, alpha: 0.02 });
});
