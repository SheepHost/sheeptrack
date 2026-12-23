// Operator administration: overview, organization list and sheet, deletion, plans and billing journal, and who may use any of it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { OPERATOR } from '../auth/decorators.js';
import { Client, start, type Harness } from './harness.js';

const run = randomUUID().slice(0, 8);
const OPERATOR_EMAIL = `admin-op-${run}@e2e.test`;
const UNVERIFIED_OPERATOR_EMAIL = `admin-op-unverified-${run}@e2e.test`;
const PASSWORD = 'correct horse battery';
const OP = '/api/v1/operator';
let h: Harness;
let operator: Client;
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  process.env.OPERATOR_EMAILS = `${OPERATOR_EMAIL}, ${UNVERIFIED_OPERATOR_EMAIL}`;
  h = await start();
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: PASSWORD, organizationName: `op-${run}` })).status, 201);
  await q('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]);
});
after(() => h?.close());

async function user(label: string) {
  const c = new Client(h.base);
  const email = `${label}-${run}-${randomUUID().slice(0, 6)}@e2e.test`;
  const s = await c.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `${label} ${run} ${randomUUID().slice(0, 4)}` });
  assert.equal(s.status, 201, s.text);
  return { client: c, email, userId: s.json.user.id as string, orgId: s.json.currentOrganizationId as string, orgName: s.json.organizations[0].name as string };
}
type U = Awaited<ReturnType<typeof user>>;
const journal = async (action: string, target?: string) => (await q('SELECT * FROM operator_audit_log WHERE action = $1 AND ($2::text IS NULL OR target = $2) ORDER BY ts DESC', [action, target ?? null])).rows;

const READS = [`${OP}/overview`, `${OP}/organizations`, `${OP}/organizations/${randomUUID()}`, `${OP}/audit`, `${OP}/billing/status`, `${OP}/plans`, `${OP}/billing`];

test('a database that stalls for a few seconds delays a sign-up, it does not refuse it', async () => {
  await q('BEGIN');
  await q("SELECT pg_advisory_xact_lock(hashtext('sheeptrack.signup'))"); // the lock every sign-up takes
  const release = sleep(6500).then(() => q('COMMIT')); // past Prisma's default limit of 5 s
  try { await user('stalled'); } finally { await release; }
});

test('access: anonymous 401, ordinary user 403, operator with an unverified e-mail 403, on every read and write route', async () => {
  const plain = await user('plain');
  const unverified = new Client(h.base);
  assert.equal((await unverified.req('POST', '/api/v1/auth/signup', { email: UNVERIFIED_OPERATOR_EMAIL, password: PASSWORD, organizationName: `unv-${run}` })).status, 201);
  const writes: [string, string, unknown?][] = [
    ['POST', `${OP}/organizations/${plain.orgId}/deletion`, {}], ['DELETE', `${OP}/organizations/${plain.orgId}/deletion`],
    ['PATCH', `${OP}/organizations/${plain.orgId}`, { status: 'suspended' }], ['POST', `${OP}/plans`, { name: `x-${run}` }],
  ];
  for (const [who, c, status] of [['anonymous', new Client(h.base), 401], ['ordinary user', plain.client, 403], ['unverified operator', unverified, 403]] as const) {
    for (const path of READS) assert.equal((await c.req('GET', path)).status, status, `${who} GET ${path}`);
    for (const [m, path, body] of writes) assert.equal((await c.req(m, path, body)).status, status, `${who} ${m} ${path}`);
  }
  assert.equal((await q('SELECT status FROM organizations WHERE id = $1', [plain.orgId])).rows[0].status, 'active', 'nothing was changed');
  assert.equal((await q(`SELECT count(*)::int AS n FROM plans WHERE name = $1`, [`x-${run}`])).rows[0].n, 0);
  assert.equal((await operator.req('GET', `${OP}/overview`)).status, 200);
});

/** Every route of the router that lives under /operator, read at runtime: a new operator route is covered without touching this test. */
function operatorRoutes(): { method: string; path: string }[] {
  const express = h.app.getHttpAdapter().getInstance();
  const stack: any[] = (express.router ?? express._router).stack;
  return stack.flatMap((l) => {
    const path = l.route?.path;
    if (typeof path !== 'string' || !/^\/api\/v1\/operator(\/|$)/.test(path)) return [];
    return Object.keys(l.route.methods).filter((m) => !['head', '_all'].includes(m)).map((m) => ({ method: m.toUpperCase(), path }));
  });
}

test('operator routes, listed from the router: each one refuses anonymous (401), an ordinary user, a viewer and an organization owner (403)', async () => {
  const routes = operatorRoutes();
  assert.ok(routes.length >= 15, `only ${routes.length} operator routes found`);
  const plain = await user('sweep-plain');
  const viewer = await user('sweep-viewer');
  const host = await user('sweep-host');
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [viewer.userId, host.orgId]);
  const failures: string[] = [];
  for (const { method, path } of routes) {
    const url = path.replace(/:(\w+)/g, () => randomUUID());
    for (const [who, c, status] of [['anonymous', new Client(h.base), 401], ['ordinary user', plain.client, 403], ['viewer', viewer.client, 403], ['owner', host.client, 403]] as const) {
      const r = await c.req(method, url, method === 'GET' ? undefined : {});
      if (r.status !== status) failures.push(`${who} ${method} ${path} -> ${r.status}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('operator routes carry @Operator(): a controller under /operator without it fails here', () => {
  const discovery = h.app.select(DiscoveryModule).get(DiscoveryService);
  const bare: string[] = [];
  let seen = 0;
  for (const { metatype } of discovery.getControllers()) {
    if (!metatype) continue;
    const prefix = String(Reflect.getMetadata('path', metatype) ?? '');
    if (!/(^|\/)operator(\/|$)/.test(prefix)) continue;
    seen++;
    if (!Reflect.getMetadata(OPERATOR, metatype)) bare.push(metatype.name);
  }
  assert.ok(seen >= 1, 'operator controller not found');
  assert.deepEqual(bare, []);
});

test('/me tells whether the user is the operator: not for others, not with an unverified e-mail, not during a support session', async () => {
  const plain = await user('plain-me');
  assert.equal((await plain.client.req('GET', '/api/v1/me')).json.isOperator, false);
  assert.equal((await operator.req('GET', '/api/v1/me')).json.isOperator, true);
  const unverified = new Client(h.base);
  const s = await unverified.req('POST', '/api/v1/auth/login', { email: UNVERIFIED_OPERATOR_EMAIL, password: PASSWORD });
  assert.equal(s.json.isOperator, false);
  await q('UPDATE users SET email_verified_at = now() WHERE email = $1', [UNVERIFIED_OPERATOR_EMAIL]);
  assert.equal((await unverified.req('GET', '/api/v1/me')).json.isOperator, true, 'verified now');
  await q('UPDATE users SET email_verified_at = NULL WHERE email = $1', [UNVERIFIED_OPERATOR_EMAIL]);

  // Support session: the operator acts as an owner, who must not see the administration.
  assert.equal((await plain.client.req('POST', `/api/v1/organizations/${plain.orgId}/support-access`, { hours: 2 })).status, 201);
  const op2 = new Client(h.base);
  assert.equal((await op2.req('POST', '/api/v1/auth/login', { email: OPERATOR_EMAIL, password: PASSWORD })).status, 200);
  const imp = await op2.req('POST', `${OP}/support/impersonate`, { organizationId: plain.orgId, userId: plain.userId });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.json.isOperator, false);
  assert.ok(imp.json.support);
  assert.equal((await op2.req('GET', '/api/v1/me')).json.isOperator, false);
  assert.equal((await op2.req('GET', `${OP}/overview`)).status, 403, 'a support session cannot use operator routes');
  assert.equal((await journal('operator.support.impersonate', plain.userId)).length, 1, 'in the operator journal too');
});

test('overview: counts, plans, subscriptions, estimated revenue, usage of the month and the last journal entries', async () => {
  const before = (await operator.req('GET', `${OP}/overview`)).json;
  const a = await user('ov-a'), b = await user('ov-b');
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `ov-${run}`, stripePriceId: `price_ov_${run}`, monthlyPriceCents: 1999 })).json;
  await operator.req('PATCH', `${OP}/organizations/${a.orgId}`, { planId: plan.id });
  await operator.req('PATCH', `${OP}/organizations/${b.orgId}`, { status: 'suspended' });
  await q(`UPDATE organizations SET deletion_scheduled_at = now() + interval '7 days' WHERE id = $1`, [b.orgId]);
  await q(`UPDATE organizations SET billing_status = 'active', stripe_subscription_id = $2, billing_currency = 'eur' WHERE id = $1`, [a.orgId, `sub_ov_${run}`]);
  const period = new Date().toISOString().slice(0, 7);
  await q(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1, $3, 'events', 1234), ($1, $3, 'replay_sessions', 7), ($1, $3, 'replay_bytes', 4096), ($2, $3, 'events', 6), ($2, $3, 'flag_evaluations', 99)`, [a.orgId, b.orgId, period]);

  const r = await operator.req('GET', `${OP}/overview`);
  assert.equal(r.status, 200, r.text);
  const o = r.json;
  assert.equal(o.organizations.total - before.organizations.total, 2);
  assert.equal(o.organizations.suspended - before.organizations.suspended, 1);
  assert.equal(o.organizations.deleting - before.organizations.deleting, 1);
  assert.equal(o.plans.find((p: { planId: string }) => p.planId === plan.id).organizations, 1);
  assert.equal(o.plans.find((p: { planId: null }) => p.planId === null).organizations - before.plans.find((p: { planId: null }) => p.planId === null).organizations, 1, 'organizations without plan');
  assert.equal(o.subscriptions.active - before.subscriptions.active, 1);
  assert.equal(o.mrr.estimate, true, 'flagged as an estimate');
  const eur = (m: typeof o.mrr) => m.byCurrency.find((l: { currency: string }) => l.currency === 'eur')?.amountCents ?? 0;
  assert.equal(eur(o.mrr) - eur(before.mrr), 1999, 'one active subscription on a plan priced 19.99');
  assert.equal(o.usage.period, period);
  assert.equal(o.usage.events - before.usage.events, 1240);
  assert.equal(o.usage.replay_sessions - before.usage.replay_sessions, 7);
  assert.equal(o.usage.replay_bytes - before.usage.replay_bytes, 4096);
  assert.ok(o.audit.length >= 1 && o.audit.length <= 10);
  assert.ok(o.audit[0].actorEmail === OPERATOR_EMAIL, 'journal entries name the operator');
  assert.ok(!JSON.stringify(o).includes('ai_api_key'), 'no secret in the payload');
});

test('overview: revenue estimate of a plan subscription (displayed price) and of the hosted offer (catalog prices)', async () => {
  const eur = (m: { byCurrency: { currency: string; amountCents: number }[] }) => m.byCurrency.find((l) => l.currency === 'eur')?.amountCents ?? 0;
  // The price goes in first: subscriptions of earlier tests that were unpriced become priced with it and belong to the "before" figure.
  const key = `price_mrrproj_${run}`;
  await q(`INSERT INTO billing_prices (stripe_price_id, product_key, currency, unit_amount, active) VALUES ($1, 'premium', 'eur', 777, true)`, [key]);
  const before = (await operator.req('GET', `${OP}/overview`)).json;
  const priced = await user('mrr-plan'), hosted = await user('mrr-hosted');
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `mrr-${run}`, stripePriceId: `price_mrr_${run}`, monthlyPriceCents: 1999 })).json;
  await operator.req('PATCH', `${OP}/organizations/${priced.orgId}`, { planId: plan.id });
  await q(`UPDATE organizations SET billing_status = 'active', stripe_subscription_id = $2, billing_currency = 'eur' WHERE id = $1`, [priced.orgId, `sub_mrr1_${run}`]);
  await q(`UPDATE organizations SET billing_status = 'active', stripe_subscription_id = $2, billing_currency = 'eur', billing_plan = 'premium' WHERE id = $1`, [hosted.orgId, `sub_mrr2_${run}`]);
  try {
    const after = (await operator.req('GET', `${OP}/overview`)).json;
    // The catalog may already hold a project price: the newest one wins, ours is the newest.
    assert.equal(eur(after.mrr) - eur(before.mrr), 1999 + 777);
    assert.equal(after.mrr.byCurrency.find((l: { currency: string }) => l.currency === 'eur').subscriptions - (before.mrr.byCurrency.find((l: { currency: string }) => l.currency === 'eur')?.subscriptions ?? 0), 2);
  } finally { await q('DELETE FROM billing_prices WHERE stripe_price_id = $1', [key]); }
});

test('organization list: pagination, search by name / id / member e-mail, filters, sort, bounds', async () => {
  const tag = `lst${randomUUID().slice(0, 6)}`;
  const mine: U[] = [];
  for (let i = 0; i < 5; i++) {
    const c = new Client(h.base);
    const email = `${tag}-${i}@e2e.test`;
    const s = await c.req('POST', '/api/v1/auth/signup', { email, password: PASSWORD, organizationName: `${tag} org ${String.fromCharCode(65 + i)}` });
    mine.push({ client: c, email, userId: s.json.user.id, orgId: s.json.currentOrganizationId, orgName: `${tag} org ${String.fromCharCode(65 + i)}` });
  }
  const get = (qs: string) => operator.req('GET', `${OP}/organizations?${qs}`);

  const p1 = (await get(`q=${tag}&pageSize=2&sort=name&dir=asc`)).json;
  assert.equal(p1.total, 5);
  assert.deepEqual(p1.items.map((o: { name: string }) => o.name), [`${tag} org A`, `${tag} org B`]);
  const p3 = (await get(`q=${tag}&pageSize=2&page=3&sort=name&dir=asc`)).json;
  assert.deepEqual(p3.items.map((o: { name: string }) => o.name), [`${tag} org E`], 'last, short page');
  assert.deepEqual((await get(`q=${tag}&pageSize=2&page=4`)).json.items, [], 'past the end: an empty page, not an error');
  assert.equal((await get(`q=${tag}&sort=name&dir=desc`)).json.items[0].name, `${tag} org E`);
  const seen = new Set<string>();
  for (const page of [1, 2, 3]) for (const o of (await get(`q=${tag}&pageSize=2&page=${page}&sort=members`)).json.items) seen.add(o.id);
  assert.equal(seen.size, 5, 'sorting on a tie never repeats or skips a row across pages');

  assert.equal((await get(`q=${mine[2].email.toUpperCase()}`)).json.items[0].id, mine[2].orgId, 'member e-mail, any case');
  assert.equal((await get(`q=${mine[3].orgId}`)).json.total, 1, 'organization id');
  assert.equal((await get(`q=${encodeURIComponent('%')}`)).json.items.every((o: { name: string }) => o.name.includes('%')), true, '% is a character, not a wildcard');
  assert.equal((await get(`q=${encodeURIComponent(`${tag}'; DROP TABLE organizations;--`)}`)).json.total, 0);
  assert.equal((await get(`q=${randomUUID()}`)).json.total, 0, 'unknown id');

  await operator.req('PATCH', `${OP}/organizations/${mine[0].orgId}`, { status: 'suspended' });
  assert.deepEqual((await get(`q=${tag}&status=suspended`)).json.items.map((o: { id: string }) => o.id), [mine[0].orgId]);
  assert.equal((await get(`q=${tag}&status=active`)).json.total, 4);
  await q(`UPDATE organizations SET deletion_scheduled_at = now() + interval '3 days' WHERE id = $1`, [mine[1].orgId]);
  assert.deepEqual((await get(`q=${tag}&status=deleting`)).json.items.map((o: { id: string }) => o.id), [mine[1].orgId]);
  assert.equal((await get(`q=${tag}&planId=none`)).json.total >= 0, true);
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `lst-${tag}` })).json;
  await operator.req('PATCH', `${OP}/organizations/${mine[4].orgId}`, { planId: plan.id });
  assert.deepEqual((await get(`q=${tag}&planId=${plan.id}`)).json.items.map((o: { id: string }) => o.id), [mine[4].orgId]);
  await q(`UPDATE organizations SET billing_status = 'past_due' WHERE id = $1`, [mine[4].orgId]);
  assert.deepEqual((await get(`q=${tag}&billingStatus=past_due`)).json.items.map((o: { id: string }) => o.id), [mine[4].orgId]);

  for (const bad of ['page=0', 'pageSize=101', 'pageSize=0', 'sort=password', 'dir=sideways', 'status=gone', 'planId=zzz', `q=${'a'.repeat(101)}`, 'page=1&page=2']) {
    assert.equal((await get(bad)).status, 400, bad);
  }
  assert.equal((await get('pageSize=100')).status, 200);
  assert.equal((await get('pageSize=1')).json.items.length, 1);
});

test('organization list: usage of the month, effective limits, counts and no secret', async () => {
  const a = await user('lst-usage');
  await q(`UPDATE organizations SET ai_api_key = 'enc:secret', ai_api_key_hint = '1234' WHERE id = $1`, [a.orgId]);
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `lim-${run}`, limits: { events_per_month: 5000, projects: 3 } })).json;
  await operator.req('PATCH', `${OP}/organizations/${a.orgId}`, { planId: plan.id });
  await q(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1, $2, 'events', 4200)`, [a.orgId, new Date().toISOString().slice(0, 7)]);
  const r = await operator.req('GET', `${OP}/organizations?q=${a.orgId}`);
  const o = r.json.items[0];
  assert.equal(o.usage.events, 4200);
  assert.equal(o.limits.events_per_month, 5000);
  assert.equal(o.members, 1);
  assert.equal(o.projects, 0);
  assert.equal(o.plan.name, `lim-${run}`);
  assert.ok(!r.text.includes('enc:secret') && !r.text.includes('aiApiKey'));
});

test('organization sheet: members, usage, limits, Stripe links, support grant and journals; unknown and malformed ids', async () => {
  const a = await user('sheet');
  assert.equal((await operator.req('GET', `${OP}/organizations/${randomUUID()}`)).status, 404);
  assert.equal((await operator.req('GET', `${OP}/organizations/not-a-uuid`)).status, 400);
  await q(`UPDATE organizations SET stripe_customer_id = $2, stripe_subscription_id = $3, billing_status = 'active', ai_api_key = 'enc:secret' WHERE id = $1`, [a.orgId, `cus_${run}`, `sub_${run}`]);
  let d = (await operator.req('GET', `${OP}/organizations/${a.orgId}`)).json;
  assert.equal(d.name, a.orgName);
  assert.deepEqual(d.members.map((m: { email: string; role: string }) => [m.email, m.role]), [[a.email, 'owner']]);
  assert.equal(d.billing.status, 'active');
  assert.equal(d.billing.customerUrl, `https://dashboard.stripe.com/customers/cus_${run}`, 'no Stripe key in the test environment: no test/ segment');
  assert.equal(d.billing.subscriptionUrl, `https://dashboard.stripe.com/subscriptions/sub_${run}`);
  assert.equal(d.supportGrant, null);
  assert.ok(!JSON.stringify(d).includes('enc:secret'));
  assert.equal((await a.client.req('POST', `/api/v1/organizations/${a.orgId}/support-access`, { hours: 2 })).status, 201);
  d = (await operator.req('GET', `${OP}/organizations/${a.orgId}`)).json;
  assert.ok(d.supportGrant.expiresAt);
  await operator.req('PATCH', `${OP}/organizations/${a.orgId}`, { status: 'suspended' });
  d = (await operator.req('GET', `${OP}/organizations/${a.orgId}`)).json;
  assert.equal(d.status, 'suspended');
  assert.ok(d.audit.some((e: { action: string }) => e.action === 'operator.organization.update'), 'organization journal');
  assert.ok(d.operatorJournal.some((e: { action: string; organizationId: string }) => e.action === 'operator.organization.update' && e.organizationId === a.orgId), 'operator journal');
});

test('organization update: unknown plan, empty change, unknown organization; plan removal; every change is journaled with the previous values', async () => {
  const a = await user('upd');
  const url = `${OP}/organizations/${a.orgId}`;
  assert.equal((await operator.req('PATCH', url, { planId: randomUUID() })).status, 400, 'unknown plan is not a 404');
  assert.equal((await operator.req('PATCH', url, {})).status, 400, 'empty change');
  assert.equal((await operator.req('PATCH', url, { status: 'gone' })).status, 400);
  assert.equal((await operator.req('PATCH', `${OP}/organizations/${randomUUID()}`, { status: 'suspended' })).status, 404);
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `upd-${run}` })).json;
  assert.equal((await operator.req('PATCH', url, { planId: plan.id })).status, 200);
  assert.equal((await operator.req('PATCH', url, { planId: null })).status, 200);
  assert.equal((await q('SELECT plan_id FROM organizations WHERE id = $1', [a.orgId])).rows[0].plan_id, null);
  assert.equal((await operator.req('PATCH', url, { status: 'suspended' })).status, 200);
  const rows = (await journal('operator.organization.update', a.orgId)).reverse();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].metadata.from, { planId: plan.id, status: 'active' });
  assert.equal(rows[0].actor.startsWith('user:'), true);
  assert.equal(rows[0].organization_id, a.orgId);
});

test('deletion: schedule with a grace period, cancel, refused while a subscription renews, unknown organization', async () => {
  const a = await user('del');
  const url = `${OP}/organizations/${a.orgId}/deletion`;
  assert.equal((await operator.req('POST', `${OP}/organizations/${randomUUID()}/deletion`, {})).status, 404);
  assert.equal((await operator.req('POST', url, { graceDays: 91 })).status, 400);
  assert.equal((await operator.req('POST', url, { graceDays: -1 })).status, 400);

  await q(`UPDATE organizations SET stripe_subscription_id = $2, billing_status = 'active', cancel_at_period_end = false WHERE id = $1`, [a.orgId, `sub_del_${run}`]);
  const refused = await operator.req('POST', url, { graceDays: 7 });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.subscriptionActive, true);
  assert.equal((await q('SELECT deletion_scheduled_at FROM organizations WHERE id = $1', [a.orgId])).rows[0].deletion_scheduled_at, null);

  await q(`UPDATE organizations SET cancel_at_period_end = true WHERE id = $1`, [a.orgId]);
  const ok = await operator.req('POST', url, { graceDays: 7 });
  assert.equal(ok.status, 200, ok.text);
  const days = (new Date(ok.json.scheduledAt).getTime() - new Date(ok.json.requestedAt).getTime()) / 86_400_000;
  assert.equal(Math.round(days), 7);
  assert.equal((await operator.req('GET', `${OP}/organizations/${a.orgId}`)).json.deletionScheduledAt !== null, true);
  assert.equal((await operator.req('POST', url, {})).status, 200, 'scheduling again moves the date, with the default grace period');
  assert.equal((await operator.req('DELETE', url)).status, 204);
  assert.equal((await q('SELECT deletion_scheduled_at FROM organizations WHERE id = $1', [a.orgId])).rows[0].deletion_scheduled_at, null);
  assert.equal((await operator.req('DELETE', url)).status, 204, 'cancelling twice is harmless');
  assert.equal((await operator.req('DELETE', `${OP}/organizations/${randomUUID()}/deletion`)).status, 404);
  assert.equal((await journal('operator.organization.deletion.schedule', a.orgId)).length, 2);
  assert.equal((await journal('operator.organization.deletion.cancel', a.orgId)).length, 2);
  const orgJournal = (await q(`SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE 'operator.organization.deletion%'`, [a.orgId])).rows;
  assert.equal(orgJournal.length, 4, 'the organization journal (read as table owner) holds the same four actions');
});

test('plans: create, edit and delete are journaled; a plan used by organizations is refused with their number', async () => {
  const name = `crud-${run}`;
  const created = await operator.req('POST', `${OP}/plans`, { name, limits: { events_per_month: 10 }, features: { sso: true }, monthlyPriceCents: 500 });
  assert.equal(created.status, 201, created.text);
  assert.equal((await operator.req('POST', `${OP}/plans`, { name })).status, 409, 'duplicate name');
  const other = (await operator.req('POST', `${OP}/plans`, { name: `${name}-2`, stripePriceId: `price_crud_${run}` })).json;
  assert.equal((await operator.req('PATCH', `${OP}/plans/${created.json.id}`, { stripePriceId: `price_crud_${run}` })).status, 409, 'duplicate Stripe price is a conflict, not a 404');
  assert.equal((await operator.req('PATCH', `${OP}/plans/${randomUUID()}`, { name: 'x' })).status, 404);
  assert.equal((await operator.req('PATCH', `${OP}/plans/${created.json.id}`, { limits: { events_per_month: -1 } })).status, 400);
  assert.equal((await operator.req('PATCH', `${OP}/plans/${created.json.id}`, { monthlyPriceCents: 999, limits: { events_per_month: 20 } })).status, 200);

  const a = await user('plan-use'), b = await user('plan-use-2');
  for (const x of [a, b]) await operator.req('PATCH', `${OP}/organizations/${x.orgId}`, { planId: created.json.id });
  const listed = (await operator.req('GET', `${OP}/plans`)).json.find((p: { id: string }) => p.id === created.json.id);
  assert.equal(listed._count.organizations, 2);
  const refused = await operator.req('DELETE', `${OP}/plans/${created.json.id}`);
  assert.equal(refused.status, 409);
  assert.equal(refused.json.organizations, 2);
  assert.match(refused.json.message, /still used/);
  for (const x of [a, b]) await operator.req('PATCH', `${OP}/organizations/${x.orgId}`, { planId: null });
  assert.equal((await operator.req('DELETE', `${OP}/plans/${created.json.id}`)).status, 204);
  assert.equal((await operator.req('DELETE', `${OP}/plans/${created.json.id}`)).status, 404);
  assert.equal((await operator.req('DELETE', `${OP}/plans/${other.id}`)).status, 204);
  assert.equal((await journal('operator.plan.create', created.json.id)).length, 1);
  assert.deepEqual((await journal('operator.plan.update', created.json.id)).at(0)?.metadata.fields.sort(), ['limits', 'monthlyPriceCents']);
  assert.equal((await journal('operator.plan.delete', created.json.id)).at(0)?.metadata.name, name);
});

test('plan deletion race: an organization that picks the plan between the check and the delete gets a 409, not a 500', async () => {
  const plan = (await operator.req('POST', `${OP}/plans`, { name: `race-${run}` })).json;
  const users = await Promise.all([user('race-a'), user('race-b'), user('race-c')]);
  const results = await Promise.all([
    operator.req('DELETE', `${OP}/plans/${plan.id}`),
    ...users.map((u) => operator.req('PATCH', `${OP}/organizations/${u.orgId}`, { planId: plan.id })),
  ]);
  assert.ok(results.every((r) => r.status < 500), results.map((r) => r.status).join(','));
  const used = (await q('SELECT count(*)::int AS n FROM organizations WHERE plan_id = $1', [plan.id])).rows[0].n;
  const gone = (await q('SELECT count(*)::int AS n FROM plans WHERE id = $1', [plan.id])).rows[0].n === 0;
  assert.ok(!(gone && used > 0), 'never a deleted plan still referenced');
});

test('billing: Stripe status exposes presence and mode, never a key; settings, product and price changes are journaled', async () => {
  const s = await operator.req('GET', `${OP}/billing/status`);
  assert.equal(s.status, 200);
  assert.deepEqual(Object.keys(s.json).sort(), ['apiBase', 'defaultCurrency', 'hosted', 'mode', 'multiTenant', 'prices', 'secretKey', 'webhookSecret']);
  assert.equal(s.json.secretKey, false);
  assert.equal(s.json.mode, null);
  assert.equal(typeof s.json.prices.total, 'number');
  assert.ok(!/sk_|whsec/i.test(s.text));

  const before = (await operator.req('GET', `${OP}/billing`)).json.settings;
  assert.equal((await operator.req('PATCH', `${OP}/billing/settings`, { freeLimits: { events_per_month: 12345 } })).status, 200);
  await operator.req('PATCH', `${OP}/billing/settings`, { freeLimits: before.freeLimits });
  assert.equal((await operator.req('PATCH', `${OP}/billing/settings`, { freeLimits: { bogus: 1 } })).status, 400, 'invalid: refused and not journaled');
  assert.equal((await journal('operator.billing.settings')).length >= 2, true);
  assert.equal((await operator.req('PATCH', `${OP}/billing/products/premium`, { description: 'x'.repeat(401) })).status, 400);
  assert.equal((await operator.req('PATCH', `${OP}/billing/products/ghost`, { active: false })).status, 404);
  assert.equal((await operator.req('PATCH', `${OP}/billing/products/premium`, { active: true })).status, 200);
  assert.ok((await journal('operator.billing.product', 'premium')).length >= 1);
  assert.equal((await operator.req('DELETE', `${OP}/billing/prices/price_ghost_${run}`)).status, 404);
  assert.equal((await journal('operator.billing.price.remove', `price_ghost_${run}`)).length, 0, 'nothing happened, nothing journaled');
});

test('journal: newest first, paginated by date, names the operator, validated parameters', async () => {
  for (let i = 0; i < 3; i++) await operator.req('POST', `${OP}/plans`, { name: `jr-${i}-${run}` });
  const first = (await operator.req('GET', `${OP}/audit?limit=2`)).json;
  assert.equal(first.items.length, 2);
  assert.ok(first.nextBefore);
  assert.ok(new Date(first.items[0].ts) >= new Date(first.items[1].ts));
  const second = (await operator.req('GET', `${OP}/audit?limit=2&before=${encodeURIComponent(first.nextBefore)}`)).json;
  assert.equal(second.items[0].id !== first.items[1].id, true);
  assert.ok(second.items.every((e: { ts: string }) => new Date(e.ts) <= new Date(first.items[1].ts)));
  assert.ok(!second.items.some((e: { id: string }) => first.items.some((f: { id: string }) => f.id === e.id)), 'no entry on two pages');
  // Entries written at the very same instant (several actions in one request) must each show up on exactly one page.
  const stamp = new Date(Date.now() + 3_600_000).toISOString();
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push((await q(`INSERT INTO operator_audit_log (actor, action, target, ts) VALUES ('user:x', 'operator.test.same-ts', $1, $2::timestamptz + interval '123 microseconds') RETURNING id`, [`same-ts-${run}`, stamp])).rows[0].id);
  const seen: string[] = [];
  try {
    let cursor = '';
    for (let guard = 0; guard < 20; guard++) {
      const page = (await operator.req('GET', `${OP}/audit?limit=2${cursor ? `&before=${cursor}` : ''}`)).json;
      seen.push(...page.items.map((e: { id: string }) => e.id));
      if (!page.nextBefore) break;
      cursor = page.nextBefore;
    }
  } finally { await q('DELETE FROM operator_audit_log WHERE id = ANY($1::uuid[])', [ids]); } // the owner may; the app role may not
  assert.deepEqual(ids.filter((id) => !seen.includes(id)), [], 'every entry of the same instant is on a page');
  assert.equal(new Set(seen).size, seen.length, 'and on one page only');
  for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'before=yesterday']) assert.equal((await operator.req('GET', `${OP}/audit?${bad}`)).status, 400, bad);
  assert.equal((await operator.req('GET', `${OP}/audit?limit=100`)).status, 200);
  assert.equal(first.items[0].actorEmail, OPERATOR_EMAIL);
});

test('journal is append-only for the application role', async () => {
  const { Client: Pg } = await import('pg');
  const app = new Pg({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  try {
    await assert.rejects(app.query(`UPDATE operator_audit_log SET action = 'x'`), /permission denied/);
    await assert.rejects(app.query(`DELETE FROM operator_audit_log`), /permission denied/);
    assert.equal((await app.query(`SELECT * FROM org_usage`)).rowCount, 0, 'row-level security still hides org_usage from the app role');
  } finally { await app.end(); }
});

test('operator_usage(): returns only the requested period, only to the application role', async () => {
  const a = await user('usage-fn');
  await q(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1, '2020-01', 'events', 5), ($1, '2020-02', 'events', 9)`, [a.orgId]);
  const { Client: Pg } = await import('pg');
  const app = new Pg({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  try {
    const r = await app.query(`SELECT * FROM operator_usage('2020-01') WHERE organization_id = $1`, [a.orgId]);
    assert.deepEqual(r.rows.map((x) => [x.metric, String(x.value)]), [['events', '5']]);
    assert.equal((await app.query(`SELECT * FROM operator_usage('1999-01')`)).rowCount, 0);
  } finally { await app.end(); }
});
