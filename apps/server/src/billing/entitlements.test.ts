import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../config.js';
import { MODULE_INFO, MODULE_KEYS } from '../modules/keys.js';
import { entitlementsOf, exceedsPaid, mergeLimits, pickLimits, PLAN_KEYS, PLAN_MODULES, PLAN_OFFER, PLAN_UPCOMING, retainedDeadline, type EntitlementFields } from './catalog.js';
import { EntitlementsService, SeatsExhaustedException } from './entitlements.service.js';

const NOW = new Date('2026-12-10T00:00:00Z');
const org = (o: Partial<EntitlementFields> = {}): EntitlementFields => ({
  billingStatus: 'active', billingPlan: 'free', billingSeats: 0, retainedPlan: null, retainedSeats: 0, retainedUntil: null, ...o,
});
const FREE = { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 500 };
const STARTER = { events_per_month: 250_000, replay_sessions_per_month: 500, replay_bytes_per_month: 5000 };
const PREMIUM = { events_per_month: 1_000_000, replay_sessions_per_month: 2000, replay_bytes_per_month: 9000 };
const ENTERPRISE = { events_per_month: 5_000_000, replay_sessions_per_month: 10_000, replay_bytes_per_month: 90_000 };
const SETTINGS = { defaultCurrency: 'eur', freeLimits: FREE, starterLimits: STARTER, premiumLimits: PREMIUM, enterpriseLimits: ENTERPRISE };

test('plans: what each plan is sold with; Enterprise is Premium plus its own modules; free and Starter have none', () => {
  assert.deepEqual(PLAN_OFFER.free, []);
  assert.deepEqual(PLAN_OFFER.starter, []);
  assert.deepEqual(PLAN_OFFER.premium, ['extended_replay', 's3_export', 'ai_replay', 'alerts', 'scheduled_reports', 'custom_domain', 'live_replay']);
  assert.deepEqual(PLAN_OFFER.enterprise, [...PLAN_OFFER.premium, 'sso', 'audit_log_advanced', 'custom_roles', 'scim']);
});

test('plans: only implemented modules are granted; the others are listed as upcoming, never both', () => {
  for (const plan of PLAN_KEYS) {
    assert.deepEqual(PLAN_MODULES[plan], PLAN_OFFER[plan].filter((k) => MODULE_INFO[k].implemented), plan);
    assert.deepEqual(PLAN_UPCOMING[plan], PLAN_OFFER[plan].filter((k) => !MODULE_INFO[k].implemented), plan);
    assert.equal(PLAN_MODULES[plan].length + PLAN_UPCOMING[plan].length, PLAN_OFFER[plan].length, plan);
  }
  for (const k of ['extended_replay', 's3_export', 'sso', 'audit_log_advanced'] as const) assert.ok(PLAN_MODULES.enterprise.includes(k), `${k} ships today`);
  for (const k of MODULE_KEYS) assert.ok(PLAN_OFFER.enterprise.includes(k), `${k} is sold in some plan`);
});

test('entitlementsOf: nothing outside a paid status, whatever the stored values say', () => {
  for (const billingStatus of ['none', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid']) {
    assert.deepEqual(entitlementsOf(org({ billingStatus, billingPlan: 'enterprise', billingSeats: 5, retainedPlan: 'enterprise', retainedUntil: new Date('2027-01-01') }), NOW), { plan: 'free', seats: null, modules: [] }, billingStatus);
  }
  for (const billingStatus of ['active', 'trialing', 'past_due']) assert.equal(entitlementsOf(org({ billingStatus, billingPlan: 'premium' }), NOW).plan, 'premium', billingStatus);
});

test('entitlementsOf: seats only count for Enterprise; 0 means no cap (an old subscription kept as it was)', () => {
  assert.deepEqual(entitlementsOf(org({ billingPlan: 'premium', billingSeats: 7 }), NOW).seats, null);
  assert.deepEqual(entitlementsOf(org({ billingPlan: 'enterprise', billingSeats: 5 }), NOW).seats, 5);
  assert.deepEqual(entitlementsOf(org({ billingPlan: 'enterprise', billingSeats: 0 }), NOW).seats, null);
});

test('entitlementsOf: a decrease keeps the higher plan and seats until the period end, not a second longer', () => {
  const down = org({ billingPlan: 'premium', retainedPlan: 'enterprise', retainedSeats: 8, retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.deepEqual(entitlementsOf(down, NOW), { plan: 'enterprise', seats: 8, modules: PLAN_MODULES.enterprise });
  assert.equal(entitlementsOf(down, new Date('2026-12-19T23:59:59Z')).plan, 'enterprise');
  assert.equal(entitlementsOf(down, new Date('2026-12-20T00:00:00Z')).plan, 'premium', 'the boundary instant is already the new period');
  const fewer = org({ billingPlan: 'enterprise', billingSeats: 3, retainedPlan: 'enterprise', retainedSeats: 8, retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.equal(entitlementsOf(fewer, NOW).seats, 8);
  assert.equal(entitlementsOf(fewer, new Date('2026-12-20T00:00:00Z')).seats, 3);
  const unlimited = org({ billingPlan: 'enterprise', billingSeats: 3, retainedPlan: 'enterprise', retainedSeats: 0, retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.equal(entitlementsOf(unlimited, NOW).seats, null, 'an uncapped old subscription stays uncapped until the period end');
  const up = org({ billingPlan: 'enterprise', billingSeats: 4, retainedPlan: 'premium', retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.equal(entitlementsOf(up, NOW).seats, 4, 'a retained lower plan never lowers what is paid now');
});

test('entitlementsOf: an unknown plan in storage is the free plan', () => {
  assert.equal(entitlementsOf(org({ billingPlan: 'platinum' }), NOW).plan, 'free');
});

test('pickLimits: only the three quotas, only real non-negative numbers', () => {
  assert.deepEqual(pickLimits({ events_per_month: 5, projects: 3, ingest_rps: 9, replay_sessions_per_month: -1, replay_bytes_per_month: 'x' }), { events_per_month: 5 });
  assert.deepEqual(pickLimits(null), {});
  assert.deepEqual(pickLimits({ events_per_month: 0 }), { events_per_month: 0 }, '0 is a real limit');
});

test('mergeLimits: plan values win (null = unlimited); projects: the given cap, or none', () => {
  assert.deepEqual(mergeLimits({ ingest_rps: 1000 }, { events_per_month: 7 }, 1), { ingest_rps: 1000, events_per_month: 7, projects: 1 });
  assert.deepEqual(mergeLimits({ ingest_rps: 1000 }, { events_per_month: 7 }, null), { ingest_rps: 1000, events_per_month: 7 });
  assert.deepEqual(mergeLimits({ ingest_rps: 1000, events_per_month: 5, projects: 10 }, { events_per_month: 7 }, 1), { ingest_rps: 1000, events_per_month: 5, projects: 10 });
  const unlimited = mergeLimits({ ingest_rps: 1000, events_per_month: null, projects: null } as never, { events_per_month: 7 }, 1);
  assert.equal('events_per_month' in unlimited, false);
  assert.equal('projects' in unlimited, false);
});

function service(mode: 'single' | 'multi', stripe: boolean, row: object | null = null, settings: object = SETTINGS, counts = { members: 0, invitations: 0 }) {
  const saved = { stripe: config.stripe, mode: config.tenancyMode };
  (config as any).stripe = stripe ? { secretKey: 'sk', webhookSecret: 'wh', apiBase: 'http://x' } : undefined;
  (config as any).tenancyMode = mode;
  const prisma = {
    billingSettings: { findUnique: async () => settings }, organization: { findUnique: async () => row },
    membership: { count: async () => counts.members }, invitation: { count: async () => counts.invitations },
  };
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

test('limitsFor: hosted offer = free (1 project), Starter (5 projects), Premium and Enterprise (unlimited projects, their own allowance); a decrease keeps the old plan until the period end', async () => {
  const { svc, restore } = service('multi', true);
  try {
    assert.deepEqual(await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: null }), { ingest_rps: 1000, ...FREE, projects: 1 });
    assert.deepEqual(await svc.limitsFor({ ...org({ billingPlan: 'starter' }), plan: null }), { ingest_rps: 1000, ...STARTER, projects: 5 });
    const toStarter = org({ billingPlan: 'starter', retainedPlan: 'premium', retainedUntil: new Date(Date.now() + 86_400_000) });
    assert.equal((await svc.limitsFor({ ...toStarter, plan: null })).projects, undefined, 'Premium kept until the period end: still unlimited');
    assert.deepEqual(await svc.limitsFor({ ...org({ billingPlan: 'premium' }), plan: null }), { ingest_rps: 1000, ...PREMIUM }, 'no projects key = unlimited');
    assert.deepEqual(await svc.limitsFor({ ...org({ billingPlan: 'enterprise', billingSeats: 3 }), plan: null }), { ingest_rps: 1000, ...ENTERPRISE });
    const canceled = await svc.limitsFor({ ...org({ billingStatus: 'canceled', billingPlan: 'premium' }), plan: null });
    assert.equal(canceled.projects, 1, 'a cancelled subscription is back to the free project');
    const pastDue = await svc.limitsFor({ ...org({ billingStatus: 'past_due', billingPlan: 'premium' }), plan: null });
    assert.equal(pastDue.events_per_month, PREMIUM.events_per_month, 'card being retried: still premium');
    const shrinking = await svc.limitsFor({ ...org({ billingPlan: 'premium', retainedPlan: 'enterprise', retainedSeats: 3, retainedUntil: new Date(Date.now() + 86_400_000) }), plan: null });
    assert.equal(shrinking.events_per_month, ENTERPRISE.events_per_month);
    const negotiated = await svc.limitsFor({ ...org({ billingPlan: 'premium' }), plan: { limits: { events_per_month: 9_000_000, projects: 12 } } });
    assert.equal(negotiated.events_per_month, 9_000_000, 'a plan assigned by the operator wins over the plan allowance');
    assert.equal(negotiated.projects, 12);
  } finally { restore(); }
});

test('limitsFor: settings are read from the database; an empty allowance means unlimited', async () => {
  const { svc, restore } = service('multi', true, null, { defaultCurrency: 'usd', freeLimits: {}, premiumLimits: {}, enterpriseLimits: {} });
  try {
    const l = await svc.limitsFor({ ...org({ billingStatus: 'none' }), plan: null });
    assert.deepEqual(l, { ingest_rps: 1000, projects: 1 });
    assert.equal((await svc.settings()).defaultCurrency, 'usd');
  } finally { restore(); }
});

test('hasModule: hosted = the modules of the plan, only while the subscription is paid; unknown keys are never granted', async () => {
  const row = org({ billingPlan: 'premium', billingStatus: 'active' });
  const { svc, restore } = service('multi', true, row);
  try {
    assert.equal(await svc.hasModule('o', 'extended_replay'), true);
    assert.equal(await svc.hasModule('o', 'ai_replay'), true, 'AI summaries ship with Premium');
    assert.equal(await svc.hasModule('o', 's3_export'), true);
    assert.equal(await svc.hasModule('o', 'sso'), false, 'sso is Enterprise only');
    assert.equal(await svc.hasModule('o', 'nope'), false);
    row.billingPlan = 'enterprise';
    assert.equal(await svc.hasModule('o', 'sso'), true);
    assert.equal(await svc.hasModule('o', 'audit_log_advanced'), true);
    row.billingStatus = 'canceled';
    assert.equal(await svc.hasModule('o', 'sso'), false, 'cancelled: modules gone');
    row.billingStatus = 'past_due';
    assert.equal(await svc.hasModule('o', 'sso'), true, 'card being retried: still on');
    row.billingPlan = 'premium';
    row.retainedPlan = 'enterprise';
    row.retainedUntil = new Date(Date.now() + 60_000);
    assert.equal(await svc.hasModule('o', 'sso'), true, 'downgraded plan keeps its modules until the period end');
    row.retainedUntil = new Date(Date.now() - 1);
    assert.equal(await svc.hasModule('o', 'sso'), false);
  } finally { restore(); }
});

test('hasModule: unknown organization is refused', async () => {
  const { svc, restore } = service('multi', true, null);
  try { assert.equal(await svc.hasModule('ghost', 'sso'), false); } finally { restore(); }
});

test('hasModule: self-hosted and billing-less instances have no subscription: always false (the licence is the gate\'s business)', async () => {
  for (const [mode, stripe] of [['single', false], ['single', true], ['multi', false]] as const) {
    const { svc, restore } = service(mode, stripe, org({ billingPlan: 'enterprise', billingStatus: 'active' }));
    try { assert.equal(await svc.hasModule('o', 'sso'), false, `${mode}/${stripe}`); } finally { restore(); }
  }
});

test('assertSeatFree: Enterprise refuses a member or invitation beyond the paid seats (402 seats_exhausted); everything else is free', async () => {
  const ent = org({ billingPlan: 'enterprise', billingSeats: 3 });
  const refused = (e: any) => e instanceof SeatsExhaustedException && e.getStatus() === 402 && (e.getResponse() as any).error === 'seats_exhausted' && (e.getResponse() as any).seats === 3;
  for (const [counts, ok] of [[{ members: 2, invitations: 0 }, true], [{ members: 3, invitations: 0 }, false], [{ members: 2, invitations: 1 }, false], [{ members: 1, invitations: 1 }, true]] as const) {
    const { svc, restore } = service('multi', true, ent, SETTINGS, counts);
    try {
      if (ok) await svc.assertSeatFree('o'); else await assert.rejects(svc.assertSeatFree('o'), refused, JSON.stringify(counts));
    } finally { restore(); }
  }
  // Accepting an invitation: it already counts in `invitations`, so 2 members + this invitation fits 3 seats, 3 members + it does not.
  for (const [counts, ok] of [[{ members: 2, invitations: 1 }, true], [{ members: 3, invitations: 1 }, false]] as const) {
    const { svc, restore } = service('multi', true, ent, SETTINGS, counts);
    try {
      if (ok) await svc.assertSeatFree('o', { holdsSeat: true }); else await assert.rejects(svc.assertSeatFree('o', { holdsSeat: true }), refused);
    } finally { restore(); }
  }
  for (const row of [org({ billingPlan: 'premium' }), org({ billingPlan: 'enterprise', billingSeats: 0 }), org({ billingPlan: 'enterprise', billingSeats: 3, billingStatus: 'canceled' }), org()]) {
    const { svc, restore } = service('multi', true, row, SETTINGS, { members: 50, invitations: 50 });
    try { await svc.assertSeatFree('o'); } finally { restore(); }
  }
  for (const [mode, stripe] of [['single', true], ['multi', false]] as const) {
    const { svc, restore } = service(mode, stripe, ent, SETTINGS, { members: 50, invitations: 0 });
    try { await svc.assertSeatFree('o'); } finally { restore(); }
  }
});

test('exceedsPaid: only an order above what the period is paid for (kept rights included) is invoiced now', () => {
  const paid = (o: Partial<EntitlementFields>) => entitlementsOf(org(o), NOW);
  const keptEnt5 = paid({ billingPlan: 'premium', retainedPlan: 'enterprise', retainedSeats: 5, retainedUntil: new Date('2026-12-20T00:00:00Z') });
  assert.equal(exceedsPaid(keptEnt5, 'enterprise', 3), false, 'back up after a decrease: already paid');
  assert.equal(exceedsPaid(keptEnt5, 'enterprise', 5), false, 'exactly what was paid');
  assert.equal(exceedsPaid(keptEnt5, 'enterprise', 6), true, 'one seat above');
  assert.equal(exceedsPaid(keptEnt5, 'premium', 1), false);
  const expired = paid({ billingPlan: 'premium', retainedPlan: 'enterprise', retainedSeats: 5, retainedUntil: new Date('2026-12-10T00:00:00Z') });
  assert.equal(exceedsPaid(expired, 'enterprise', 3), true, 'the kept rights ended with their period: Enterprise is new');
  assert.equal(exceedsPaid(paid({ billingPlan: 'premium' }), 'enterprise', 3), true);
  assert.equal(exceedsPaid(paid({ billingPlan: 'premium' }), 'premium', 1), false);
  assert.equal(exceedsPaid(paid({ billingPlan: 'starter' }), 'starter', 1), false);
  assert.equal(exceedsPaid(paid({ billingPlan: 'starter' }), 'premium', 1), true);
  assert.equal(exceedsPaid(paid({ billingPlan: 'premium' }), 'starter', 1), false);
  assert.equal(exceedsPaid(paid({}), 'starter', 1), true, 'free pays from the first plan');
  assert.equal(exceedsPaid(paid({ billingPlan: 'enterprise', billingSeats: 0 }), 'enterprise', 10_000), false, 'an old Enterprise subscription has no seat cap');
  assert.equal(exceedsPaid(paid({ billingPlan: 'enterprise', billingSeats: 4 }), 'enterprise', 4), false);
  assert.equal(exceedsPaid(paid({ billingPlan: 'enterprise', billingSeats: 4 }), 'enterprise', 5), true);
  assert.equal(exceedsPaid(paid({ billingStatus: 'canceled', billingPlan: 'enterprise', billingSeats: 9 }), 'premium', 1), true, 'nothing is paid outside a paid status');
});

test('retainedDeadline: a running retention keeps its deadline, a new one ends with the period, an ended one is replaced', () => {
  const end = new Date('2026-12-20T00:00:00Z'), next = new Date('2027-01-20T00:00:00Z');
  assert.equal(retainedDeadline(null, end, NOW), end);
  assert.equal(retainedDeadline(end, next, NOW), end, 'a later period end never stretches it');
  assert.equal(retainedDeadline(end, new Date('2026-12-15T00:00:00Z'), NOW), end, 'nor does an earlier one cut what was paid');
  assert.equal(retainedDeadline(new Date('2026-12-09T00:00:00Z'), next, NOW), next, 'an ended retention gives way to a new decrease');
  assert.equal(retainedDeadline(NOW, next, NOW), next, 'the boundary instant is already over');
});
