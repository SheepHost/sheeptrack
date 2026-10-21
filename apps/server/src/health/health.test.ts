import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, metricsAllowed } from './health.controller.js';
import { driftRatio } from '../retention/metering.service.js';
import { validatePlanJson } from '../orgs/operator.controller.js';

const req = (headers: Record<string, string>, remoteAddress: string) => ({ headers, socket: { remoteAddress } }) as never;

test('/metrics without token: private socket and no proxy header only', () => {
  assert.equal(metricsAllowed(req({}, '172.18.0.5'), undefined), 'ok');
  assert.equal(metricsAllowed(req({}, '::ffff:10.0.0.3'), undefined), 'ok');
  assert.equal(metricsAllowed(req({}, '203.0.113.4'), undefined), 'hidden');
  assert.equal(metricsAllowed(req({ 'x-forwarded-for': '203.0.113.4' }, '172.18.0.5'), undefined), 'hidden', 'went through Traefik');
});

test('/metrics with token: Bearer must match, network position is irrelevant', () => {
  assert.equal(metricsAllowed(req({ authorization: 'Bearer s3cret' }, '203.0.113.4'), 's3cret'), 'ok');
  assert.equal(metricsAllowed(req({ authorization: 'Bearer nope!!' }, '127.0.0.1'), 's3cret'), 'denied');
  assert.equal(metricsAllowed(req({}, '127.0.0.1'), 's3cret'), 'denied');
});

test('isPrivateAddress', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '::1', 'fd12::1']) assert.ok(isPrivateAddress(a), a);
  for (const a of ['172.32.0.1', '8.8.8.8', '2001:db8::1', undefined]) assert.ok(!isPrivateAddress(a), String(a));
});

test('usage drift ratio and plan validation', () => {
  assert.equal(driftRatio(0, 0), 0);
  assert.ok(driftRatio(100, 100) === 0 && driftRatio(98, 100) > 0.01 && driftRatio(995, 1000) < 0.01);
  assert.doesNotThrow(() => validatePlanJson({ projects: 3, events_per_month: null }, { sso: false }));
  assert.throws(() => validatePlanJson({ nope: 1 }));
  assert.throws(() => validatePlanJson({ projects: -1 }));
  assert.throws(() => validatePlanJson({}, { sso: 'yes' }));
});
