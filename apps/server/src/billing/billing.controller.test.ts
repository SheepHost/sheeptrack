import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException } from '@nestjs/common';
import { BillingController } from './billing.controller.js';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const PLAN = '00000000-0000-4000-8000-0000000000b1';
const setup = () => {
  const calls: string[] = [];
  const billing = { checkoutPlan: async (...a: unknown[]) => { calls.push(`checkout:${a.join(',')}`); return { url: 'u' }; }, portal: async (...a: unknown[]) => { calls.push(`portal:${a.join(',')}`); return { url: 'p' }; } };
  return { calls, ctrl: new BillingController(billing as never) };
};
const t = (principal: object) => ({ orgId: ORG, role: 'owner', principal }) as never;
const user = { kind: 'user', id: 'u1', orgId: ORG };

test('checkout and portal: the owner goes through, with their own user id', async () => {
  const { ctrl, calls } = setup();
  assert.deepEqual(await ctrl.checkout(t(user), ORG, { planId: PLAN }), { url: 'u' });
  assert.deepEqual(await ctrl.portal(t(user), ORG), { url: 'p' });
  assert.deepEqual(calls, [`checkout:${ORG},${PLAN},u1`, `portal:${ORG}`]);
});

test('checkout and portal: a support session (operator acting as the owner) and an API key are refused before Stripe is touched', () => {
  const support = { ...user, support: { operatorId: 'op', expiresAt: Date.now() + 60_000 } };
  const key = { kind: 'api_key', id: 'k1', orgId: ORG, projectId: 'p', scopes: ['read', 'write'] };
  for (const [who, principal] of [['support session', support], ['API key', key]] as const) {
    const { ctrl, calls } = setup();
    assert.throws(() => ctrl.checkout(t(principal), ORG, { planId: PLAN }), ForbiddenException, `checkout, ${who}`);
    assert.throws(() => ctrl.portal(t(principal), ORG), ForbiddenException, `portal, ${who}`);
    assert.deepEqual(calls, [], `${who}: no call to the billing service`);
  }
});
