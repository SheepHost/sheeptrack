import { expect as baseExpect, test, type Page, type Route } from '@playwright/test';

// The first page load of a cold dev server compiles the lazy admin chunk: give assertions room.
const expect = baseExpect.configure({ timeout: 12_000 });

/** Administration (operator) against a fake API with a little state: the real server is covered by its own e2e. */
const operator = {
  user: { id: 'user-1', email: 'romain@sheeptrack.local', name: 'Romain' },
  organizations: [{ id: 'org-1', name: 'Home', role: 'owner' }],
  currentOrganizationId: 'org-1', tenancyMode: 'multi', isOperator: true,
};
const usage = { events: 1200, replay_sessions: 12, replay_bytes: 3 * 1024 ** 2 };
const row = (i: number, over: Record<string, unknown> = {}) => ({
  id: `org-${i}`, name: `Acme ${String(i).padStart(3, '0')}`, status: 'active', plan: { id: 'plan-a', name: 'Pro' }, billingStatus: 'active', cancelAtPeriodEnd: false,
  billingPlan: 'premium', seats: null, modules: [], members: 3, projects: 2, usage, limits: { events_per_month: 10_000 }, createdAt: '2026-11-01T10:00:00Z', deletionScheduledAt: null, ...over,
});
const detail = (r: ReturnType<typeof row>, over: Record<string, unknown> = {}) => ({
  id: r.id, name: r.name, status: r.status, createdAt: r.createdAt, deletionRequestedAt: null, deletionScheduledAt: r.deletionScheduledAt, plan: r.plan,
  billing: { status: r.billingStatus, currency: 'eur', currentPeriodEnd: '2027-01-01T00:00:00Z', cancelAtPeriodEnd: false, billingPlan: 'enterprise', seats: 5, modules: ['sso'], hasCustomer: true, hasSubscription: true,
    mode: 'test', customerUrl: 'https://dashboard.stripe.com/test/customers/cus_1', subscriptionUrl: 'https://dashboard.stripe.com/test/subscriptions/sub_1' },
  projects: 2, members: [{ userId: 'u-9', email: 'owner@acme.test', name: 'Owner', role: 'owner' }], usage, limits: { events_per_month: 10_000 }, period: '2026-12',
  supportGrant: { expiresAt: '2026-12-20T00:00:00Z' }, audit: [], operatorJournal: [], ...over,
});

interface Fake {
  operator: boolean; rows: Record<string, unknown>[]; plans: Record<string, unknown>[]; overviewStatus: number; patchDelay: number; patchStatus: number;
  grant: boolean; calls: { patch: unknown[]; deletion: number; deletePlan: string[]; operatorCalls: number; orgQueries: string[] };
  taxEnabled?: boolean;
  prices: { stripePriceId: string; productKey: string; currency: string | null; unitAmount: number | null; active: boolean; removedAt: string | null; refreshedAt: string | null; createdAt: string }[];
}
const price = (id: string, removedAt: string | null = null) => ({ stripePriceId: id, productKey: 'premium', currency: 'eur', unitAmount: 1999, active: !removedAt, removedAt, refreshedAt: '2026-12-05T10:00:00Z', createdAt: '2026-12-01T10:00:00Z' });
const fresh = (): Fake => ({
  operator: true, rows: [row(1), row(2, { name: 'Zeta', plan: null, billingStatus: 'none' })],
  plans: [{ id: 'plan-a', name: 'Pro', limits: { events_per_month: 10_000 }, features: { sso: true }, stripePriceId: 'price_pro', monthlyPriceCents: 1999, _count: { organizations: 2 } },
    { id: 'plan-b', name: 'Spare', limits: {}, features: {}, stripePriceId: null, monthlyPriceCents: null, _count: { organizations: 0 } }],
  overviewStatus: 200, patchDelay: 0, patchStatus: 200, grant: true, calls: { patch: [], deletion: 0, deletePlan: [], operatorCalls: 0, orgQueries: [] },
  prices: [price('price_live'), price('price_old', '2026-12-10T10:00:00Z')],
});

const consoleErrors = new WeakMap<Page, string[]>();
async function mockApi(page: Page, s: Fake): Promise<void> {
  const errs: string[] = [];
  consoleErrors.set(page, errs);
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text())) errs.push(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => errs.push((e.stack ?? e.message).slice(0, 2500)));
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, { ...operator, isOperator: s.operator });
    if (path === '/api/v1/organizations') return reply(200, operator.organizations);
    if (path === '/api/v1/projects') return reply(200, []);
    if (!path.startsWith('/api/v1/operator/')) return reply(200, []);
    s.calls.operatorCalls++;
    const op = path.slice('/api/v1/operator'.length);
    if (op === '/overview') {
      if (s.overviewStatus !== 200) return reply(s.overviewStatus, { message: 'down' });
      return reply(200, { organizations: { total: s.rows.length, active: s.rows.length, suspended: 0, deleting: 0 }, plans: [{ planId: 'plan-a', name: 'Pro', organizations: 2 }, { planId: null, name: null, organizations: 1 }],
        subscriptions: { active: 2, trialing: 0, past_due: 1, canceled: 0, none: 1, other: 0 }, mrr: { byCurrency: [{ currency: 'eur', amountCents: 39_980, subscriptions: 2 }, { currency: 'usd', amountCents: 1000, subscriptions: 1 }], unpriced: 1, estimate: true },
        usage: { ...usage, period: '2026-12' }, audit: [{ id: 'a1', actor: 'user-1', actorEmail: 'romain@sheeptrack.local', action: 'operator.plan.create', target: 'plan-a', organizationId: null, metadata: {}, ts: '2026-12-05T10:00:00Z' }] });
    }
    if (op === '/audit') return reply(200, { items: [], nextBefore: null });
    if (op === '/organizations') {
      s.calls.orgQueries.push(url.search);
      const page = Number(url.searchParams.get('page') ?? 1), size = Number(url.searchParams.get('pageSize') ?? 25);
      let list = [...s.rows] as ReturnType<typeof row>[];
      const q = url.searchParams.get('q')?.toLowerCase();
      if (q) list = list.filter((r) => r.name.toLowerCase().includes(q));
      if (url.searchParams.get('sort') === 'name') list.sort((a, b) => a.name.localeCompare(b.name) * (url.searchParams.get('dir') === 'desc' ? -1 : 1));
      return reply(200, { items: list.slice((page - 1) * size, page * size), total: list.length, page, pageSize: size, period: '2026-12' });
    }
    const m = /^\/organizations\/([^/]+)(\/deletion)?$/.exec(op);
    if (m) {
      const r = s.rows.find((x) => x['id'] === m[1]) as ReturnType<typeof row> | undefined;
      if (!r) return reply(404, { message: 'not found' });
      if (m[2]) { s.calls.deletion++; r.deletionScheduledAt = req.method() === 'POST' ? '2027-01-05T00:00:00Z' : null; return reply(req.method() === 'POST' ? 200 : 204, req.method() === 'POST' ? { pending: true, scheduledAt: r.deletionScheduledAt } : {}); }
      if (req.method() === 'PATCH') {
        s.calls.patch.push(req.postDataJSON());
        await new Promise((res) => setTimeout(res, s.patchDelay));
        if (s.patchStatus !== 200) return reply(s.patchStatus, { message: 'boom' });
        Object.assign(r, req.postDataJSON());
        return reply(200, {});
      }
      return reply(200, detail(r, { supportGrant: s.grant ? { expiresAt: '2026-12-20T00:00:00Z' } : null }));
    }
    if (op === '/plans') return reply(200, s.plans);
    const pm = /^\/plans\/([^/]+)$/.exec(op);
    if (pm && req.method() === 'DELETE') {
      s.calls.deletePlan.push(pm[1]);
      const p = s.plans.find((x) => x['id'] === pm[1]) as { _count: { organizations: number } } | undefined;
      if (p && p._count.organizations > 0) return reply(409, { message: 'Plan is still used by organizations', organizations: p._count.organizations });
      s.plans = s.plans.filter((x) => x['id'] !== pm[1]);
      return reply(204, {});
    }
    if (op === '/billing/status') return reply(200, { multiTenant: true, hosted: true, secretKey: true, webhookSecret: false, mode: 'test', apiBase: null, prices: { total: 3, active: 2, unread: 1, lastRefresh: '2026-12-05T10:00:00Z' }, defaultCurrency: 'eur' });
    if (op === '/billing/settings' && req.method() === 'PATCH') { s.taxEnabled = (req.postDataJSON() as { taxEnabled: boolean }).taxEnabled; return reply(200, {}); }
    if (op === '/billing') return reply(200, { settings: { taxEnabled: !!s.taxEnabled, defaultCurrency: 'eur', freeLimits: { events_per_month: 1000 }, starterLimits: { events_per_month: 250_000 }, premiumLimits: { events_per_month: 1_000_000 }, enterpriseLimits: { events_per_month: 5_000_000 } },
      products: [{ key: 'premium', kind: 'plan', name: 'Premium', description: '', active: true, sortOrder: 1, prices: s.prices }] });
    const pr = /^\/billing\/prices(?:\/([^/]+))?$/.exec(op);
    if (pr && req.method() === 'DELETE') { // the row stays, marked removed (subscribers keep it)
      const p = s.prices.find((x) => x.stripePriceId === pr[1] && !x.removedAt);
      if (!p) return reply(404, { message: 'not found' });
      Object.assign(p, { removedAt: '2026-12-15T10:00:00Z', active: false });
      return reply(204, {});
    }
    if (pr && req.method() === 'POST') {
      const body = req.postDataJSON() as { stripePriceId: string };
      const p = s.prices.find((x) => x.stripePriceId === body.stripePriceId);
      if (p && !p.removedAt) return reply(409, { message: 'Stripe price already registered' });
      if (p) Object.assign(p, { removedAt: null, active: true }); else s.prices.push(price(body.stripePriceId));
      return reply(201, s.prices.find((x) => x.stripePriceId === body.stripePriceId));
    }
    return reply(404, { message: 'unknown' });
  });
}

test('operator journey: menu entry, overview, list, search, sheet, suspend with confirmation', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/overview');
  await page.getByRole('link', { name: 'Administration' }).first().click();
  await expect(page).toHaveURL(/\/admin\/overview/);
  await expect(page.locator('[data-test="orgs-total"]')).toContainText('2');
  await expect(page.locator('[data-test="mrr"]')).toHaveText(['€399.80', '$10.00']); // one line per currency, never summed
  await expect(page.locator('[data-test="mrr-note"]')).toContainText('Estimated');
  await expect(page.getByText('1 active subscription(s) with no known price')).toBeVisible();

  await page.getByRole('tab', { name: 'Organizations' }).or(page.getByRole('link', { name: 'Organizations' })).first().click();
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search' }).fill('zeta');
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(1);
  await expect(page).toHaveURL(/q=zeta/);

  await page.getByRole('link', { name: 'Zeta' }).click();
  await expect(page.locator('[data-test="org-name"]')).toHaveText('Zeta');
  await page.locator('[data-test="suspend"]').click();
  await expect(page.getByRole('dialog')).toContainText('Members keep access');
  expect(s.calls.patch).toHaveLength(0); // nothing is sent before the confirmation
  await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
  await expect(page.locator('[data-test="org-status"]')).toHaveText('Suspended');
  expect(s.calls.patch).toEqual([{ status: 'suspended' }]);
  await expect(page.locator('[data-test="reactivate"]')).toBeVisible();
});

test('a non-operator typing /admin gets the 404 page, no menu entry, and no operator call', async ({ page }) => {
  const s = fresh();
  s.operator = false;
  await mockApi(page, s);
  await page.goto('/admin/organizations');
  await expect(page.getByRole('link', { name: 'Administration' })).toHaveCount(0);
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(0);
  await expect(page.getByText('owner@acme.test')).toHaveCount(0);
  expect(s.calls.operatorCalls).toBe(0);
  await page.goto('/overview');
  await expect(page.getByRole('link', { name: 'Administration' })).toHaveCount(0);
});

test('zero organizations shows an empty state, not an empty table', async ({ page }) => {
  const s = fresh();
  s.rows = [];
  await mockApi(page, s);
  await page.goto('/admin/organizations');
  await expect(page.getByText('No organizations', { exact: true })).toBeVisible();
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(0);
});

test('500 organizations: paged, sortable, the page lives in the address', async ({ page }) => {
  const s = fresh();
  s.rows = Array.from({ length: 500 }, (_, i) => row(i + 1));
  await mockApi(page, s);
  await page.goto('/admin/organizations');
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(25);
  await expect(page.locator('[data-test="range"]')).toContainText('1–25 of 500');
  await expect(page.locator('[data-test="page-of"]')).toContainText('Page 1 of 20');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.locator('[data-test="range"]')).toContainText('26–50 of 500');
  await page.reload(); // same view after a reload
  await expect(page.locator('[data-test="range"]')).toContainText('26–50 of 500');
  await page.getByRole('button', { name: 'Organization' }).click();
  await expect(page.getByRole('columnheader', { name: /Organization/ })).toHaveAttribute('aria-sort', /ascending|descending/);
  await page.goto('/admin/organizations?page=999'); // past the end: back to a real page, no blank table
  await expect(page.locator('[data-test="org-row"]')).toHaveCount(25);
  await expect(page).toHaveURL(/page=20/);
});

test('deleting a plan that organizations use is refused with the count; an unused one goes away', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/admin/plans');
  const used = page.locator('[data-test="plan-row"]', { has: page.getByText('Pro', { exact: true }) });
  await used.getByRole('button', { name: /Delete/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).last().click();
  await expect(page.getByText(/used by 2 organization/).first()).toBeVisible();
  await expect(page.locator('[data-test="plan-row"]', { has: page.getByText('Pro', { exact: true }) })).toHaveCount(1);
  const spare = page.locator('[data-test="plan-row"]', { has: page.getByText('Spare', { exact: true }) });
  await spare.getByRole('button', { name: /Delete/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).last().click();
  await expect(page.locator('[data-test="plan-row"]', { has: page.getByText('Spare', { exact: true }) })).toHaveCount(0);
});

test('double click on a confirmed action sends one request; a failure keeps the sheet and says so', async ({ page }) => {
  const s = fresh();
  s.patchDelay = 400;
  await mockApi(page, s);
  await page.goto('/admin/organizations/org-1');
  await page.locator('[data-test="suspend"]').click();
  const ok = page.getByRole('dialog').getByRole('button', { name: 'Suspend' });
  await ok.dblclick();
  await expect(page.locator('[data-test="org-status"]')).toHaveText('Suspended');
  expect(s.calls.patch).toHaveLength(1);

  s.patchStatus = 500; s.patchDelay = 0;
  await page.locator('[data-test="reactivate"]').click();
  await expect(page.getByText(/Reactivating failed|boom/).first()).toBeVisible();
  await expect(page.locator('[data-test="org-name"]')).toBeVisible(); // the sheet stays
  await expect(page.locator('[data-test="reactivate"]')).toBeEnabled(); // and the lock is released: one can retry
});

test('reload during a slow action: the page comes back with the server state', async ({ page }) => {
  const s = fresh();
  s.patchDelay = 1500;
  await mockApi(page, s);
  await page.goto('/admin/organizations/org-1');
  await page.locator('[data-test="suspend"]').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
  await page.reload();
  await expect(page.locator('[data-test="org-name"]')).toHaveText('Acme 001');
  await expect(page.locator('[data-test="org-status"]')).toHaveText(/Active|Suspended/); // whichever the server settled on, never a blank page
});

test('overview failure shows a message with a retry that works', async ({ page }) => {
  const s = fresh();
  s.overviewStatus = 500;
  await mockApi(page, s);
  await page.goto('/admin/overview');
  await expect(page.getByRole('button', { name: /Retry/i })).toBeVisible();
  s.overviewStatus = 200;
  await page.getByRole('button', { name: /Retry/i }).click();
  await expect(page.locator('[data-test="orgs-total"]')).toContainText('2');
});

test('no support grant: "Sign in" is disabled and says why; with one, it asks to confirm', async ({ page }) => {
  const s = fresh();
  s.grant = false;
  await mockApi(page, s);
  await page.goto('/admin/organizations/org-1');
  await expect(page.locator('[data-test="impersonate"]')).toBeDisabled();
  await expect(page.locator('[data-test="no-grant"]')).toBeVisible();
  s.grant = true;
  await page.reload();
  await expect(page.locator('[data-test="impersonate"]')).toBeEnabled();
  await page.locator('[data-test="impersonate"]').click();
  await expect(page.getByRole('dialog')).toContainText('owner@acme.test');
  await page.getByRole('button', { name: 'Cancel' }).click();
});

test('licences page explains the command and has no key field', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/admin/licenses');
  await expect(page.locator('[data-test="issue-cmd"]')).toContainText('node ee/tools/issue-license.mjs');
  await expect(page.locator('textarea, input[type="password"]')).toHaveCount(0);
});

test('tax switch: on asks first and cancelling changes nothing; off saves at once', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/admin/billing');
  await expect(page.locator('[data-test="tax-off"]')).toBeVisible();
  await page.locator('[data-test="tax-toggle"]').getByRole('switch').click();
  await expect(page.getByText('Collect tax with Stripe Tax?')).toBeVisible();
  expect(s.taxEnabled).toBeUndefined(); // nothing sent before the confirmation
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Collect tax with Stripe Tax?')).toBeHidden();
  expect(s.taxEnabled).toBeUndefined();
  await page.locator('[data-test="tax-toggle"]').getByRole('switch').click();
  await page.getByRole('button', { name: 'Switch on' }).click();
  await expect(page.locator('[data-test="tax-on"]')).toBeVisible();
  expect(s.taxEnabled).toBe(true);
  await page.locator('[data-test="tax-toggle"]').getByRole('switch').click(); // off: no question
  await expect(page.locator('[data-test="tax-off"]')).toBeVisible();
  expect(s.taxEnabled).toBe(false);
});

test('billing page reports Stripe state without showing any key', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/admin/billing');
  await expect(page.locator('[data-test="secret-key"]')).toHaveText('Present');
  await expect(page.locator('[data-test="webhook-secret"]')).toHaveText('Missing');
  await expect(page.locator('[data-test="mode"]')).toHaveText('Test mode');
  await expect(page.locator('[data-test="prices-unread"]')).toHaveText('1');
});

test('a removed price stays listed as removed, with no remove button; removing says subscribers keep it; adding the same id puts it back on sale', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/admin/billing');
  const item = (id: string) => page.locator('[data-test="product-premium"] li').filter({ hasText: id });
  await expect(item('price_old')).toContainText('Removed');
  await expect(item('price_old').getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await expect(item('price_live')).toContainText('Sellable');
  await item('price_live').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Organizations already billed at this price keep their plan')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(item('price_live')).toContainText('Removed');
  await expect(item('price_live').getByRole('button', { name: 'Remove' })).toHaveCount(0);
  expect(s.prices.find((p) => p.stripePriceId === 'price_live')?.removedAt).toBeTruthy();
  await expect(page.getByRole('dialog')).toHaveCount(0); // the closing sheet keeps the page inert until it is gone
  await page.locator('[data-test="product-premium"] input').fill('price_old');
  await expect(page.locator('[data-test="product-premium"] input')).toHaveValue('price_old');
  const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/operator/billing/prices'));
  await page.locator('[data-test="product-premium"]').getByRole('button', { name: 'Add', exact: true }).click();
  expect((await posted).postDataJSON()).toEqual({ productKey: 'premium', stripePriceId: 'price_old' });
  await expect(item('price_old')).toContainText('Sellable');
  await expect(item('price_old').getByRole('button', { name: 'Remove' })).toHaveCount(1);
});

test.afterEach(({ page }) => { expect(consoleErrors.get(page) ?? [], 'no error in the browser console').toEqual([]); });
