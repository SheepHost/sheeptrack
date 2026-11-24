import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { ExperimentsService } from './experiments.service.js';

const ORG = 'org-1', PROJECT = 'project-1', EXP = 'exp-1', FLAG = 'flag-1';
const flagRow = (variants = ['control', 'a']) => ({
  id: FLAG, projectId: PROJECT, key: 'checkout', environment: 'prod', name: '', description: '', active: true, rolloutPercent: 50, version: 4,
  filters: [{ conditions: [], rollout_percent: 20, variant: 'a' }], variants: variants.map((key) => ({ key, weight: 50 })), payloads: null, serverOnly: false,
  scheduleOn: null, scheduleOff: null, dependsOn: null,
});

/**
 * ExperimentsService over fakes. `stopsLeft`: how many conditional "running -> stopped" updates succeed (1 = this call is the first stop,
 * 0 = a concurrent stop already committed). `flagNow`: the flag as the transaction re-reads it.
 */
function service(o: { stopsLeft?: number; flagNow?: ReturnType<typeof flagRow> | null } = {}) {
  const calls: string[] = [];
  let stopsLeft = o.stopsLeft ?? 1;
  const experiment = { id: EXP, projectId: PROJECT, status: 'running', startedAt: new Date(0), endedAt: null, flagId: FLAG, flag: flagRow(), goal: { kind: 'event', event: 'purchase' }, results: null };
  const tx = {
    experiment: {
      findFirst: async () => experiment,
      updateMany: async () => { calls.push('experiment.updateMany'); return { count: stopsLeft-- > 0 ? 1 : 0 }; },
      findUniqueOrThrow: async () => ({ ...experiment, status: 'stopped' }),
    },
    featureFlag: {
      findUnique: async () => (o.flagNow === undefined ? flagRow() : o.flagNow),
      updateMany: async (a: { data: { variants: unknown } }) => { calls.push('featureFlag.updateMany'); written.push(a.data.variants); return { count: 1 }; },
    },
    featureFlagHistory: { create: async () => { calls.push('history.create'); } },
  };
  const written: unknown[] = [];
  const prisma = { withOrg: async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx) };
  const analytics = { scope: async () => ({}), store: { exposureOutcomes: async () => [{ variant: 'control', exposed: 1000, converted: 100 }, { variant: 'a', exposed: 1000, converted: 150 }] } };
  const invalidated: string[] = [];
  const svc = new ExperimentsService(prisma as never, analytics as never, { log: async () => undefined } as never, { invalidate: (p: string) => invalidated.push(p) } as never);
  return { svc, calls, written, invalidated };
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
