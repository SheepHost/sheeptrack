import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException } from '@nestjs/common';
import { config } from '../config.js';
import { entitlementsOf, mergeLimits, pickLimits, quotaFor, type EntitlementFields } from './catalog.js';
import { EntitlementsService } from './entitlements.service.js';

const NOW = new Date('2026-12-10T00:00:00Z');
const org = (o: Partial<EntitlementFields> = {}): EntitlementFields => ({
  billingStatus: 'active', paidProjects: 0, billingModules: [], retainedPaidProjects: 0, retainedModules: [], retainedUntil: null, ...o,
});
const FREE = { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 500 };
const PER = { events_per_month: 200_000, replay_sessions_per_month: 500, replay_bytes_per_month: 2000 };

test('entitlementsOf: nothing outside a paid status, whatever the stored values say', () => {
  for (const billingStatus of ['none', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid']) {
    assert.deepEqual(entitlementsOf(org({ billingStatus, paidProjects: 3, billingModules: ['sso'], retainedPaidProjects: 9, retainedUntil: new Date('2027-01-01') }), NOW), { paidProjects: 0, modules: [] }, billingStatus);
  }
  for (const billingStatus of ['active', 'trialing', 'past_due']) assert.equal(entitlementsOf(org({ billingStatus, paidProjects: 2 }), NOW).paidProjects, 2, billingStatus);
});

test('entitlementsOf: a decrease keeps the higher values until the period end, not a second longer', () => {
  const o = org({ paidProjects: 1, billingModules: ['sso'], retainedPaidProjects: 4, retainedModules: ['sso', 'ai_replay', 's3_export'], retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.deepEqual(entitlementsOf(o, NOW), { paidProjects: 4, modules: ['ai_replay', 's3_export', 'sso'] });
  assert.deepEqual(entitlementsOf(o, new Date('2026-12-19T23:59:59Z')).paidProjects, 4);
  assert.deepEqual(entitlementsOf(o, new Date('2026-12-20T00:00:00Z')), { paidProjects: 1, modules: ['sso'] }, 'the boundary instant is already the new period');
  assert.deepEqual(entitlementsOf({ ...o, retainedPaidProjects: 0 }, NOW).paidProjects, 1, 'retained never lowers what is paid now (an increase after a decrease)');
});

test('entitlementsOf: unknown module keys in storage are never granted', () => {
  assert.deepEqual(entitlementsOf(org({ billingModules: ['sso', 'not_a_module'] }), NOW).modules, ['sso']);
});

test('quotaFor: free allowance with 0 paid projects, then + per project; a missing key is unlimited', () => {
  assert.deepEqual(quotaFor(FREE, PER, 0), FREE);
  assert.deepEqual(quotaFor(FREE, PER, 1), { events_per_month: 250_000, replay_sessions_per_month: 600, replay_bytes_per_month: 2500 });
  assert.deepEqual(quotaFor(FREE, PER, 3).events_per_month, 650_000);
  assert.deepEqual(quotaFor({ events_per_month: 10 }, PER, 2), { events_per_month: 400_010 }, 'metrics the free allowance leaves out stay unlimited');
  assert.deepEqual(quotaFor(FREE, { events_per_month: 5 }, 0), FREE, 'per-project values do not matter with no paid project');
  assert.deepEqual(quotaFor(FREE, { events_per_month: 5 }, 2), { events_per_month: 50_010 }, 'a metric unlimited per paid project is unlimited once one is paid');
});

test('pickLimits: only the three quotas, only real non-negative numbers', () => {
  assert.deepEqual(pickLimits({ events_per_month: 5, projects: 3, ingest_rps: 9, replay_sessions_per_month: -1, replay_bytes_per_month: 'x' }), { events_per_month: 5 });
  assert.deepEqual(pickLimits(null), {});
  assert.deepEqual(pickLimits({ events_per_month: 0 }), { events_per_month: 0 }, '0 is a real limit');
});

test('mergeLimits: plan values win (null = unlimited), the project cap is 1 + paid projects', () => {
  assert.deepEqual(mergeLimits({ ingest_rps: 1000 }, { events_per_month: 7 }, 2), { ingest_rps: 1000, events_per_month: 7, projects: 3 });
  assert.deepEqual(mergeLimits({ ingest_rps: 1000, events_per_month: 5, projects: 10 }, { events_per_month: 7 }, 2), { ingest_rps: 1000, events_per_month: 5, projects: 10 });
  const unlimited = mergeLimits({ ingest_rps: 1000, events_per_month: null, projects: null } as never, { events_per_month: 7 }, 0);
  assert.equal('events_per_month' in unlimited, false);
  assert.equal('projects' in unlimited, false);
});

function service(mode: 'single' | 'multi', stripe: boolean, row: object | null = null, settings: object = { defaultCurrency: 'eur', freeLimits: FREE, projectLimits: PER }) {
  const saved = { stripe: config.stripe, mode: config.tenancyMode };
  (config as any).stripe = stripe ? { secretKey: 'sk', webhookSecret: 'wh', apiBase: 'http://x' } : undefined;
  (config as any).tenancyMode = mode;
  const prisma = { billingSettings: { findUnique: async () => settings }, organization: { findUnique: async () => row } };
  return { svc: new EntitlementsService(prisma as never), restore: () => { (config as any).stripe = saved.stripe; (config as any).tenancyMode = saved.mode; } };
}

test('limitsFor: self-hosted never has a quota or project cap, even with a plan that sets them; ingest_rps stays', async () => {
  const { svc, restore } = service('single', true);
  try {
    const l = await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: { limits: { events_per_month: 1, replay_sessions_per_month: 1, replay_bytes_per_month: 1, projects: 1, ingest_rps: 50 } } });
    assert.deepEqual(l, { ingest_rps: 50 });
  } finally { restore(); }
});

test('limitsFor: multi-tenant without Stripe keeps the plan limits only (no freemium cap nobody could lift)', async () => {
  const { svc, restore } = service('multi', false);
  try {
    assert.deepEqual(await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: null }), { ingest_rps: 1000 });
    assert.deepEqual(await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: { limits: { projects: 4, events_per_month: 9 } } }), { ingest_rps: 1000, projects: 4, events_per_month: 9 });
  } finally { restore(); }
});

test('limitsFor: hosted offer = 1 free project + allowance, then per paid project; a decrease keeps the old pool until the period end', async () => {
  const { svc, restore } = service('multi', true);
  try {
    assert.deepEqual(await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: null }), { ingest_rps: 1000, ...FREE, projects: 1 });
    const two = await svc.limitsFor({ ...org({ paidProjects: 2 }), plan: null });
    assert.equal(two.projects, 3);
    assert.equal(two.events_per_month, 450_000);
    const canceled = await svc.limitsFor({ ...org({ billingStatus: 'canceled', paidProjects: 2 }), plan: null });
    assert.equal(canceled.projects, 1, 'a cancelled subscription is back to the free project');
    const shrinking = await svc.limitsFor({ ...org({ paidProjects: 1, retainedPaidProjects: 5, retainedUntil: new Date(Date.now() + 86_400_000) }), plan: null });
    assert.equal(shrinking.projects, 6);
    const negotiated = await svc.limitsFor({ ...org({ paidProjects: 2 }), plan: { limits: { events_per_month: 5_000_000 } } });
    assert.equal(negotiated.events_per_month, 5_000_000, 'a plan assigned by the operator wins over the computed pool');
    assert.equal(negotiated.projects, 3);
  } finally { restore(); }
});

test('limitsFor: settings are read from the database; an empty free allowance means unlimited', async () => {
  const { svc, restore } = service('multi', true, null, { defaultCurrency: 'usd', freeLimits: {}, projectLimits: {} });
  try {
    const l = await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: null });
    assert.deepEqual(l, { ingest_rps: 1000, projects: 1 });
    assert.equal((await svc.settings()).defaultCurrency, 'usd');
  } finally { restore(); }
});

test('hasModule: hosted = paid modules only (and only while the subscription is paid); unknown keys are never granted', async () => {
  const row = org({ billingModules: ['sso'], billingStatus: 'active' });
  const { svc, restore } = service('multi', true, row);
  try {
    assert.equal(await svc.hasModule('o', 'sso'), true);
    assert.equal(await svc.hasModule('o', 'ai_replay'), false);
    assert.equal(await svc.hasModule('o', 'nope'), false);
    row.billingStatus = 'canceled';
    assert.equal(await svc.hasModule('o', 'sso'), false, 'cancelled: module gone');
    row.billingStatus = 'past_due';
    assert.equal(await svc.hasModule('o', 'sso'), true, 'card being retried: still on');
    row.billingModules = [];
    row.retainedModules = ['sso'];
    row.retainedUntil = new Date(Date.now() + 60_000);
    assert.equal(await svc.hasModule('o', 'sso'), true, 'removed module stays until the period end');
    row.retainedUntil = new Date(Date.now() - 1);
    assert.equal(await svc.hasModule('o', 'sso'), false);
  } finally { restore(); }
});

test('hasModule: unknown organization is refused', async () => {
  const { svc, restore } = service('multi', true, null);
  try { assert.equal(await svc.hasModule('ghost', 'sso'), false); } finally { restore(); }
});

test('hasModule: self-hosted and billing-less instances defer to the license provider (default: no)', async () => {
  for (const [mode, stripe] of [['single', false], ['single', true], ['multi', false]] as const) {
    const { svc, restore } = service(mode, stripe, org({ billingModules: ['sso'] }));
    try {
      assert.equal(await svc.hasModule('o', 'sso'), false, `${mode}/${stripe}: no license provider`);
      svc.setLicenseProvider({ hasModule: (k) => k === 'sso' });
      assert.equal(await svc.hasModule('o', 'sso'), true, `${mode}/${stripe}: licensed`);
      assert.equal(await svc.hasModule('o', 'ai_replay'), false);
    } finally { restore(); }
  }
});

test('requireModule: a clear 403 naming the module', async () => {
  const { svc, restore } = service('multi', true, org());
  try {
    await assert.rejects(svc.requireModule('o', 'sso'), (e: unknown) => {
      assert.ok(e instanceof ForbiddenException);
      const body = e.getResponse() as Record<string, unknown>;
      assert.equal(e.getStatus(), 403);
      assert.equal(body.error, 'module_not_available');
      assert.equal(body.module, 'sso');
      assert.match(String(body.message), /sso.*not enabled.*billing page/);
      return true;
    });
  } finally { restore(); }
});
