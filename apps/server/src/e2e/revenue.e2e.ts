// Revenue: setting, preview, suggestions, funnels, traffic sources, attribution and experiments, on datasets with hand-computed results.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
const DAY = 86400_000;
/** Midnight UTC, 10 days ago (projects use timezone UTC). */
const D0 = Math.floor((Date.now() - 10 * DAY) / DAY) * DAY;
const at = (days: number, hh = 0, mm = 0, ss = 0) => new Date(D0 + days * DAY + ((hh * 60 + mm) * 60 + ss) * 1000);
interface Row { name: string; did: string; at: Date; props?: Record<string, unknown> }
const api = (p: string, pid: string) => `/api/v1/projects/${pid}${p}`;
const filters = { dateFrom: at(0).toISOString(), dateTo: at(9).toISOString() };

async function project(revenue?: object): Promise<string> {
  const r = await A.client.req('POST', '/api/v1/projects', { name: `rev-${randomUUID()}`, timezone: 'UTC', ...(revenue ? { revenue } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
const insert = (pid: string, rows: Row[]) => h.owner.query(
  `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
   SELECT $1, $2, gen_random_uuid(), x.ts, x.name, x.did, 'prod', x.props::jsonb FROM unnest($3::timestamptz[], $4::text[], $5::text[], $6::text[]) AS x(ts, name, did, props)`,
  [pid, A.orgId, rows.map((r) => r.at.toISOString()), rows.map((r) => r.name), rows.map((r) => r.did), rows.map((r) => JSON.stringify(r.props ?? {}))]);
const post = async (pid: string, path: string, body: unknown) => {
  const r = await A.client.req('POST', api(`/analytics/${path}`, pid), body);
  assert.equal(r.status, 201, r.text);
  return r.json;
};
const BY_PROP = { event: 'purchase', amountProperty: 'amount', currencyProperty: 'currency' };
const EUR = { event: 'purchase', amountProperty: 'amount', currency: 'EUR' };

before(async () => { h = await start(); A = await signup(h.base, 'revenue'); });
after(() => h?.close());

test('setting: saved, replaced, cleared; a wrong one is refused with a reason; admins only', async () => {
  const pid = await project();
  const get = async () => (await A.client.req('GET', `/api/v1/projects/${pid}`)).json.revenue;
  const patch = (revenue: unknown, c = A.client) => c.req('PATCH', `/api/v1/projects/${pid}`, { revenue });
  assert.equal(await get(), null);
  assert.equal((await patch(EUR)).status, 200);
  assert.deepEqual(await get(), EUR);
  assert.equal((await patch(BY_PROP)).status, 200);
  assert.deepEqual(await get(), BY_PROP, 'replaced as a whole: the fixed currency is gone');
  for (const bad of [{ ...EUR, currency: undefined }, { ...EUR, currencyProperty: 'currency' }, { ...EUR, currency: 'eur' }, { ...EUR, currency: 'EURO' }, { ...EUR, currency: 'ZZZ' }, { ...EUR, currency: null },
    { ...EUR, event: '' }, { ...EUR, amountProperty: '' }, { event: 'purchase' }, { ...EUR, extra: 1 }, 'purchase', []]) {
    assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(await get(), BY_PROP, 'a refused setting changes nothing');
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${pid}`, { timezone: 'UTC' })).status, 200);
  assert.deepEqual(await get(), BY_PROP, 'another field leaves it alone');
  assert.equal((await patch(null)).status, 200);
  assert.equal(await get(), null);

  const V = await signup(h.base, 'revenue-viewer'), other = await signup(h.base, 'revenue-foreign');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [V.userId, A.orgId]);
  for (const [c, status] of [[V.client, 403], [other.client, 404]] as const) {
    assert.equal((await patch(EUR, c)).status, status);
    assert.equal((await c.req('POST', api('/analytics/revenue/preview', pid), EUR)).status, status);
    assert.equal((await c.req('GET', api('/analytics/revenue/suggestions', pid))).status, status);
  }
  assert.equal((await V.client.req('POST', api('/analytics/revenue', pid), {})).status, 201, 'a member reads the figures');
  assert.equal((await other.client.req('POST', api('/analytics/revenue', pid), {})).status, 404);
});

const buy = (did: string, when: Date, amount: unknown, currency?: unknown): Row => ({ name: 'purchase', did, at: when, props: { os_version: '18', amount, ...(currency === undefined ? {} : { currency }) } });

test('funnel: revenue of the people who reach the last step, inside the window, per currency and per group', async () => {
  const pid = await project();
  const go = (did: string, hh: number, country: string, cart = true): Row[] => [
    { name: 'view', did, at: at(0, hh), props: { country } }, ...(cart ? [{ name: 'cart', did, at: at(0, hh, 5) }] : [])];
  await insert(pid, [
    // u1: two purchases, one at the last instant of the window, one a second later (left out).
    ...go('u1', 10, 'FR'), buy('u1', at(0, 10, 10), 20, 'EUR'), buy('u1', at(0, 12), '30.50', 'EUR'), buy('u1', at(1, 10), 1, 'EUR'), buy('u1', at(1, 10, 0, 1), 1000, 'EUR'),
    // u2: another currency, and a partial refund.
    ...go('u2', 11, 'FR'), buy('u2', at(0, 11, 10), 40, 'USD'), buy('u2', at(0, 11, 20), -10, 'USD'),
    // u3 bought before the first step: not converted in the strict order, converted in any order.
    buy('u3', at(0, 9), 99, 'EUR'), ...go('u3', 14, 'DE'),
    // u4: an unreadable amount (the step is reached, the amount is ignored), then one without a currency.
    ...go('u4', 12, 'DE'), buy('u4', at(0, 12, 10), 'NaN', 'EUR'), buy('u4', at(0, 12, 20), 7),
    // u5 browsed under an anonymous id merged into u5.
    ...go('a5', 13, 'DE'), buy('u5', at(0, 13, 10), 5, ' eur '),
    // u6 never did the first step.
    { name: 'cart', did: 'u6', at: at(0, 15) }, buy('u6', at(0, 15, 5), 500, 'EUR'),
    { name: 'Order Completed', did: 'u6', at: at(0, 16) },
  ]);
  await h.owner.query(`INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id) VALUES ($1, $2, 'a5', 'u5')`, [pid, A.orgId]);
  const q = { filters, windowSeconds: 86400, steps: [{ event: 'view' }, { event: 'cart' }, { event: 'purchase' }] };
  assert.equal('revenue' in (await post(pid, 'funnel', q)).groups[0], false, 'nothing while revenue is not set up');

  const preview = await post(pid, 'revenue/preview', BY_PROP);
  assert.deepEqual(preview, {
    events: 11, ignored: 1, refunds: 1, buyers: 6, purchases: 9,
    amounts: [{ currency: 'EUR', amount: 1655.5 }, { currency: 'USD', amount: 30 }, { currency: null, amount: 7 }],
  });
  assert.deepEqual((await post(pid, 'revenue/preview', { ...EUR, event: 'nothing' })), { events: 0, ignored: 0, refunds: 0, buyers: 0, purchases: 0, amounts: [{ currency: 'EUR', amount: 0 }] });
  const s = (await A.client.req('GET', api('/analytics/revenue/suggestions?event=purchase', pid))).json;
  assert.deepEqual(s.events, [{ name: 'purchase', count: 11 }, { name: 'Order Completed', count: 1 }]);
  assert.deepEqual(s.amounts, [{ key: 'amount', count: 10, likely: true }]);
  assert.deepEqual(s.currencies, [{ key: 'currency', codes: ['EUR', 'USD'] }]);

  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${pid}`, { revenue: BY_PROP })).status, 200);
  const strict = (await post(pid, 'funnel', q)).groups[0];
  assert.deepEqual(strict.steps.map((x: any) => x.count), [5, 5, 4]);
  assert.deepEqual(strict.revenue, { buyers: 4, purchases: 6, amounts: [{ currency: 'EUR', amount: 56.5 }, { currency: 'USD', amount: 30 }, { currency: null, amount: 7 }] });
  const loose = (await post(pid, 'funnel', { ...q, order: 'loose' })).groups[0];
  assert.deepEqual(loose.revenue, { buyers: 5, purchases: 7, amounts: [{ currency: 'EUR', amount: 155.5 }, { currency: 'USD', amount: 30 }, { currency: null, amount: 7 }] });
  for (const order of ['strict', 'loose']) {
    const groups = (await post(pid, 'funnel', { ...q, order, breakdown: { property: 'country' } })).groups;
    const of = (b: string) => groups.find((g: any) => g.breakdown === b).revenue;
    assert.deepEqual(of('FR'), { buyers: 2, purchases: 4, amounts: [{ currency: 'EUR', amount: 51.5 }, { currency: 'USD', amount: 30 }] });
    assert.deepEqual(of('DE'), order === 'strict'
      ? { buyers: 2, purchases: 2, amounts: [{ currency: 'EUR', amount: 5 }, { currency: null, amount: 7 }] }
      : { buyers: 3, purchases: 3, amounts: [{ currency: 'EUR', amount: 104 }, { currency: null, amount: 7 }] });
    // A group cut by the breakdown limit brings no row of its own.
    assert.deepEqual((await post(pid, 'funnel', { ...q, order, breakdown: { property: 'country', limit: 1 } })).groups.map((g: any) => g.breakdown), ['DE']);
  }
  const cmp = await post(pid, 'funnel', { ...q, compare: true });
  assert.deepEqual(cmp.previous.groups[0].revenue, { buyers: 0, purchases: 0, amounts: [] });
});

test('traffic sources and attribution: each purchase is credited once, to the last (or first) touch before it', async () => {
  const pid = await project(EUR);
  const visit = (did: string, when: Date, props: object): Row => ({ name: '$pageview', did, at: when, props: { url: 'https://shop.example/', ...props } });
  await insert(pid, [
    visit('b1', at(0, 9), { utm_source: 'google', utm_campaign: 'xmas' }), { name: 'signup', did: 'b1', at: at(0, 10) }, buy('b1', at(1), 100),
    visit('b1', at(2), { utm_source: 'mail' }), buy('b1', at(3), '50'),
    visit('b2', at(0), { referrer: 'https://news.example/x' }), visit('b2', at(0, 1), { referrer: 'https://shop.example/a' }), buy('b2', at(1), 10), buy('b2', at(2), -4),
    buy('b3', at(1), 8), buy('b5', at(1), 'abc'),
    // b6 went from the shop to its payment page, on another host of the same site: not a traffic source. b7: a purchase that names its own source.
    visit('b6', at(0), { url: 'https://pay.shop.example/', referrer: 'https://shop.example/cart' }), buy('b6', at(1), 3),
    { name: 'purchase', did: 'b7', at: at(1), props: { amount: 2, utm_source: 'tiktok' } },
    visit('b4', at(0), { utm_source: 'google' }), { name: 'signup', did: 'b4', at: at(0, 1) },
  ]);
  const eur = (amount: number, buyers = 1, purchases = 1) => ({ buyers, purchases, amounts: [{ currency: 'EUR', amount }] });
  const r = await post(pid, 'revenue', { filters });
  assert.equal(r.configured, true);
  assert.deepEqual({ buyers: r.buyers, purchases: r.purchases, amounts: r.amounts }, eur(169, 5, 6));
  const by = (l: any[]) => Object.fromEntries(l.map(({ value, ...x }) => [value, x]));
  assert.deepEqual(by(r.sources), { google: eur(100), mail: eur(50), 'news.example': eur(6), tiktok: eur(2), '(direct)': eur(11, 2, 2) });
  assert.deepEqual(by(r.campaigns), { xmas: eur(100), '(none)': eur(58, 3, 3), '(direct)': eur(11, 2, 2) });

  const bySignup = await post(pid, 'attribution', { filters, conversionEvent: 'signup', dimension: 'source' });
  assert.equal(bySignup.conversions, 2);
  assert.deepEqual(bySignup.rows[0], { label: 'google', firstTouch: 2, lastTouch: 2, revenue: { first: eur(150, 1, 2), last: eur(100) } });
  assert.deepEqual(bySignup.rows.find((x: any) => x.label === 'mail'), { label: 'mail', firstTouch: 0, lastTouch: 0, revenue: { first: eur(0, 0, 0), last: eur(50) } });
  const byPurchase = await post(pid, 'attribution', { filters, conversionEvent: 'purchase', dimension: 'campaign' });
  assert.equal(byPurchase.conversions, 8, 'every purchase event converts, readable amount or not');
  assert.deepEqual(byPurchase.rows.find((x: any) => x.label === 'xmas').revenue, { first: eur(150, 1, 2), last: eur(100) });
  // The overview and the last touch of the attribution give the same money, source by source.
  const bySource = await post(pid, 'attribution', { filters, conversionEvent: 'purchase', dimension: 'source' });
  assert.deepEqual(Object.fromEntries(bySource.rows.filter((x: any) => x.revenue.last.purchases).map((x: any) => [x.label, x.revenue.last])), by(r.sources));
  // Without the setting: same conversions, no money.
  await A.client.req('PATCH', `/api/v1/projects/${pid}`, { revenue: null });
  const plain = await post(pid, 'attribution', { filters, conversionEvent: 'purchase', dimension: 'campaign' });
  assert.deepEqual(plain, { conversions: byPurchase.conversions, rows: plain.rows });
  assert.deepEqual(plain.rows.map(({ label, firstTouch, lastTouch }: any) => ({ label, firstTouch, lastTouch })), byPurchase.rows.map(({ label, firstTouch, lastTouch }: any) => ({ label, firstTouch, lastTouch })));
  assert.equal(plain.rows.some((x: any) => 'revenue' in x), false);
  assert.deepEqual(await post(pid, 'revenue', { filters }), { configured: false, buyers: 0, purchases: 0, amounts: [], sources: [], campaigns: [] });
});

test('experiment: revenue per exposed person (values of scipy.stats.ttest_ind), purchases before the exposure and other currencies left out', async () => {
  const pid = await project();
  const variants = [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }];
  const flagId = (await h.owner.query(`INSERT INTO feature_flags (project_id, organization_id, key, environment, active, variants, filters) VALUES ($1, $2, 'price', 'prod', true, $3::jsonb, '[]') RETURNING id`, [pid, A.orgId, JSON.stringify(variants)])).rows[0].id;
  const create = (goal: object) => A.client.req('POST', api('/experiments', pid), { name: 'e', flagId, goal });
  assert.match((await create({ kind: 'revenue' })).text, /Set up revenue/);
  await A.client.req('PATCH', `/api/v1/projects/${pid}`, { revenue: BY_PROP });
  assert.match((await create({ kind: 'revenue' })).text, /currency is required/);
  assert.equal((await create({ kind: 'revenue', currency: 'EURO' })).status, 400);
  assert.equal((await create({ kind: 'event', event: 'purchase', currency: 'EUR' })).status, 400);
  const e = await create({ kind: 'revenue', currency: 'EUR' });
  assert.equal(e.status, 201, e.text);
  assert.deepEqual(e.json.goal, { kind: 'revenue', revenue: { ...BY_PROP, currency: 'EUR' } });
  // The setting changes afterwards: this experiment keeps the one it was created with.
  await A.client.req('PATCH', `/api/v1/projects/${pid}`, { revenue: { event: 'other', amountProperty: 'x', currency: 'USD' } });
  assert.match((await create({ kind: 'revenue', currency: 'EUR' })).text, /is in USD/);

  const spent: [string, number, number][] = [['control', 20, 10], ['control', 20, 20], ['control', 160, 0], ['test', 30, 20], ['test', 20, 30], ['test', 150, 0]];
  const rows: Row[] = [];
  let i = 0;
  for (const [variant, n, amount] of spent) for (let k = 0; k < n; k++) {
    const did = `x${i++}`;
    rows.push({ name: '$feature_flag_called', did, at: at(1), props: { flag: 'price', variant } });
    if (amount === 10 && k === 0) rows.push(buy(did, at(1, 1), 4, 'EUR'), buy(did, at(1, 2), '6', 'EUR')); // one person, two orders
    else if (amount) rows.push(buy(did, at(1, 1), amount, 'EUR'));
    if (!amount && k === 0) rows.push(buy(did, at(0), 900, 'EUR'), buy(did, at(2), 50, 'USD')); // before the exposure; in another currency
  }
  for (const variant of ['control', 'test']) rows.push({ name: '$feature_flag_called', did: 'both', at: at(1), props: { flag: 'price', variant } });
  rows.push(buy('both', at(2), 5000, 'EUR'));
  await insert(pid, rows);
  await h.owner.query(`UPDATE experiments SET status = 'running', started_at = $2 WHERE id = $1`, [e.json.id, at(0).toISOString()]);
  const res = (await A.client.req('GET', api(`/experiments/${e.json.id}/results`, pid))).json;
  assert.equal(res.analysis, null);
  const r = res.revenue, [c, t] = r.variants;
  assert.deepEqual([c.variant, c.exposed, c.buyers, c.revenue, c.perUser], ['control', 200, 40, 600, 3]);
  assert.deepEqual([t.variant, t.exposed, t.buyers, t.revenue, t.perUser], ['test', 200, 50, 1200, 6]);
  assert.ok(Math.abs(t.comparison.pValue - 0.0007596737294285156) < 1e-9 && Math.abs(t.comparison.ci[0] - 1.26378303866967) < 1e-6, JSON.stringify(t.comparison));
  assert.deepEqual(r.otherCurrencies, [{ currency: 'USD', purchases: 2 }]);
  assert.equal(r.leader, 'test'); assert.equal(r.currency, 'EUR');

  const stop = await A.client.req('POST', api(`/experiments/${e.json.id}/stop`, pid), { winner: 'test' });
  assert.equal(stop.status, 201, stop.text);
  const frozen = (await A.client.req('GET', api(`/experiments/${e.json.id}/results`, pid))).json;
  assert.equal(frozen.frozen, true); assert.equal(frozen.winner, 'test'); assert.equal(frozen.revenue.variants[1].revenue, 1200);
});
