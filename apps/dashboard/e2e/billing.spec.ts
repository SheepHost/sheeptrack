import { expect, test, type Page, type Route } from '@playwright/test';

/** Organization > Plan against a fake API (the real server is another plan). Stripe is a fake page. */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {},
};
const GB = 1024 ** 3;
const catalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 10000, replay_sessions_per_month: 100, replay_bytes_per_month: 512 * 1024 ** 2 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' } },
      limits: { events_per_month: 1_000_000, replay_sessions_per_month: 2000, replay_bytes_per_month: 20 * GB }, modules: ['ai_replay', 'extended_replay', 's3_export'], projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 }, usd: { unitAmount: 1599, interval: 'month', perSeat: true, minSeats: 3 } },
      limits: { events_per_month: 5_000_000, replay_sessions_per_month: 10_000, replay_bytes_per_month: 100 * GB }, modules: ['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'], projects: null },
  ],
};

interface Fake {
  billing: Record<string, unknown>;
  catalogStatus: number; billingStatus: number; checkoutStatus: number; patchStatus: number; checkoutDelay: number; role: string;
  calls: { checkout: unknown[]; patch: unknown[]; portal: number };
}
const fresh = (): Fake => ({
  billing: { enabled: true, status: 'none', plan: null, billingPlan: 'free', seats: null, members: 2, invitations: 0, minSeats: 3, pendingChange: null, currentPeriodEnd: null,
    cancelAtPeriodEnd: false, hasCustomer: false, plans: [], modules: [], currency: 'eur',
    usage: { events: 900, replay_sessions: 10, replay_bytes: 256 * 1024 ** 2 }, limits: { events_per_month: 1000, replay_bytes_per_month: 512 * 1024 ** 2 } },
  catalogStatus: 200, billingStatus: 200, checkoutStatus: 200, patchStatus: 200, checkoutDelay: 0, role: 'owner', calls: { checkout: [], patch: [], portal: 0 },
});
const live = (s: Fake, plan: 'premium' | 'enterprise', seats: number | null, extra: Record<string, unknown> = {}) =>
  Object.assign(s.billing, { status: 'active', hasCustomer: true, billingPlan: plan, seats, currentPeriodEnd: '2027-01-01T00:00:00Z', modules: plan === 'premium' ? ['ai_replay'] : ['ai_replay', 'sso'], ...extra });

async function mockApi(page: Page, s: Fake): Promise<void> {
  await page.route('**/stripe-fake**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Fake Stripe</h1>' }));
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, { ...me, organizations: [{ ...me.organizations[0], role: s.role }] });
    if (path === '/api/v1/organizations') return reply(200, [{ ...me.organizations[0], role: s.role }]);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/billing/catalog') return s.catalogStatus === 200 ? reply(200, catalog) : reply(s.catalogStatus, { message: 'down' });
    if (path === '/api/v1/organizations/org-1/billing') return s.billingStatus === 200 ? reply(200, s.billing) : reply(s.billingStatus, { message: 'boom' });
    if (path.endsWith('/billing/checkout')) {
      s.calls.checkout.push(req.postDataJSON());
      await new Promise((r) => setTimeout(r, s.checkoutDelay));
      return s.checkoutStatus === 200 ? reply(200, { url: '/stripe-fake?session=1' }) : reply(s.checkoutStatus, { message: 'stripe down' });
    }
    if (path.endsWith('/billing/subscription')) {
      s.calls.patch.push(req.postDataJSON());
      if (s.patchStatus !== 200) return reply(s.patchStatus, { statusCode: s.patchStatus, message: 'Cannot go below 4 seats: the organization has 4 members.' });
      const o = req.postDataJSON() as { plan: 'premium' | 'enterprise'; seats?: number };
      live(s, o.plan, o.plan === 'enterprise' ? o.seats ?? 3 : null, { cancelAtPeriodEnd: false });
      return reply(200, {});
    }
    if (path.endsWith('/billing/portal')) { s.calls.portal++; return reply(200, { url: '/stripe-fake?portal=1' }); }
    if (path.endsWith('/modules')) {
      const owned = (s.billing.modules as string[]) ?? [];
      return reply(200, { modules: Object.fromEntries(['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'].map((k) => [k, !s.billing.enabled || owned.includes(k)])), info: {}, license: null });
    }
    if (path.endsWith('/ai')) return reply(200, { source: null, keyHint: null, setAt: null, model: 'm' });
    return reply(200, []);
  });
}

const total = (page: Page) => page.locator('[data-test="total"]');
const seats = (page: Page) => page.locator('[data-test="seats"]');
const choose = (page: Page, plan: 'premium' | 'enterprise') => page.locator(`[data-test="choose-${plan}"]`);
const payNow = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Change and pay now' }).click();
const current = (page: Page) => page.locator('[data-test="current-plan"]');

test('full journey: three plans, usage bars, seat total, checkout, back from Stripe, change', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('heading', { name: 'This month\'s usage' })).toBeVisible();
  const bars = page.getByRole('progressbar');
  await expect(bars).toHaveCount(2); // replay sessions have no limit: no bar
  await expect(bars.first()).toHaveAttribute('aria-valuenow', '90');
  await expect(page.getByText('10 / No limit')).toBeVisible();
  await expect(page.locator('[data-test^="plan-"]')).toHaveCount(3);
  await expect(current(page)).toContainText('Free');
  await expect(page.locator('[data-test="price-premium"]')).toContainText('19.99');
  await expect(page.locator('[data-test="price-enterprise"]')).toContainText('14.99');
  await expect(page.locator('[data-test="plan-free"] button')).toHaveCount(0);
  await expect(choose(page, 'premium')).toHaveText('Choose Premium');

  // Enterprise: 3 seats at least, the total follows the seats.
  await expect(seats(page)).toHaveValue('3');
  await expect(total(page)).toContainText('44.97'); // 3 x 14.99
  await page.getByRole('button', { name: 'One seat more' }).click();
  await expect(total(page)).toContainText('59.96'); // 4 x 14.99
  await page.getByRole('button', { name: 'One seat less' }).click();
  await page.getByRole('button', { name: 'One seat less' }).click({ force: true }); // already at the floor
  await expect(seats(page)).toHaveValue('3');
  await seats(page).fill('2'); await seats(page).blur();
  await expect(seats(page)).toHaveValue('3'); // 2 seats are refused: back to the minimum
  await seats(page).fill('10'); await seats(page).blur();
  await expect(total(page)).toContainText('149.90');

  await choose(page, 'enterprise').click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 10 }]);

  // Back from Stripe: the webhook has run.
  live(s, 'enterprise', 10);
  await page.goto('/organization?billing=success');
  await expect(page.getByText(/subscription is active|Thank you/i).first()).toBeVisible();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect.poll(() => page.url()).not.toContain('billing=');
  await expect(current(page)).toContainText('Enterprise');
  await expect(current(page)).toContainText('10 paid seats');
  await expect(choose(page, 'enterprise')).toBeDisabled(); // nothing changed
  await expect(choose(page, 'enterprise')).toHaveText('Current plan');
  await expect(choose(page, 'premium')).toHaveText('Switch to Premium');
  await expect(page.getByText('you keep the current plan until then')).toBeVisible();

  await page.getByRole('button', { name: 'One seat more' }).click();
  await expect(choose(page, 'enterprise')).toHaveText('Change seats');
  await choose(page, 'enterprise').click();
  await payNow(page); // more seats are invoiced at once
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 11 }]);
  await expect(current(page)).toContainText('11 paid seats');

  await page.getByRole('button', { name: 'Manage subscription and invoices' }).click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.portal).toBe(1);
});

test('Premium subscriber: sees Premium as current and can upgrade to Enterprise without a new payment page', async ({ page }) => {
  const s = fresh(); live(s, 'premium', null);
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(current(page)).toContainText('Premium');
  await expect(choose(page, 'premium')).toBeDisabled();
  await expect(choose(page, 'enterprise')).toHaveText('Upgrade to Enterprise');
  await choose(page, 'enterprise').click();
  await payNow(page); // an upgrade is invoiced at once: the owner confirms first
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 3 }]);
  await expect(current(page)).toContainText('Enterprise');
  await expect(s.calls.checkout).toHaveLength(0);
});

test('seats under the members: the floor holds and the server message is shown when refused', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { members: 4, invitations: 1 });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await seats(page).fill('3'); await seats(page).blur();
  await expect(seats(page)).toHaveValue('4'); // never under the 4 members
  s.patchStatus = 409;
  await choose(page, 'enterprise').click();
  await expect(page.getByText('Cannot go below 4 seats: the organization has 4 members.')).toBeVisible();
  await expect(choose(page, 'enterprise')).toBeEnabled();
});

test('past due: a clear warning, the plan is still shown', async ({ page }) => {
  const s = fresh(); live(s, 'premium', null, { status: 'past_due' });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('alert').filter({ hasText: 'The last payment failed' })).toBeVisible();
  await expect(current(page)).toContainText('Premium');
});

test('cancel at the period end: the end date and a resume button that keeps the plan', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { cancelAtPeriodEnd: true });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText(/The subscription ends on/)).toBeVisible();
  await page.locator('[data-test="resume"]').click();
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 5 }]);
  await expect(page.locator('[data-test="resume"]')).toHaveCount(0);
  await expect(page.getByText(/Renews on/)).toBeVisible();
});

test('a downgrade that is announced for the period end shows the pending change', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.locator('[data-test="pending"]')).toContainText('moves to Premium');
});

test('a currency with no price for a plan blocks that plan only', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/organization?tab=plan');
  await page.getByLabel('Currency').selectOption('usd');
  await expect(page.getByRole('alert').filter({ hasText: 'No price in usd' })).toBeVisible();
  await expect(choose(page, 'premium')).toBeDisabled();
  await expect(choose(page, 'enterprise')).toBeEnabled();
  await expect(total(page)).toContainText('47.97'); // 3 x 15.99
  await page.getByLabel('Currency').selectOption('eur');
  await expect(choose(page, 'premium')).toBeEnabled();
});

test('a load error is readable and Retry recovers', async ({ page }) => {
  const s = fresh(); s.billingStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load the subscription.' })).toBeVisible();
  s.billingStatus = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();
});

test('a catalog error is also a retry screen', async ({ page }) => {
  const s = fresh(); s.catalogStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load the subscription.' })).toBeVisible();
});

test('billing off: a plain message, no plan cards', async ({ page }) => {
  const s = fresh(); s.billing.enabled = false;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Online billing is not enabled on this instance.')).toBeVisible();
  await expect(page.locator('[data-test^="choose-"]')).toHaveCount(0);
});

test('checkout 500: error toast, nothing stuck, the button works again', async ({ page }) => {
  const s = fresh(); s.checkoutStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await choose(page, 'premium').click();
  await expect(page.getByText('The operation failed. Nothing was charged. Try again.')).toBeVisible();
  await expect(choose(page, 'premium')).toBeEnabled();
  s.checkoutStatus = 200;
  await choose(page, 'premium').click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toEqual([{ plan: 'premium', currency: 'eur' }, { plan: 'premium', currency: 'eur' }]);
});

test('double click: one single checkout call', async ({ page }) => {
  const s = fresh(); s.checkoutDelay = 600;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await choose(page, 'premium').dblclick();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toHaveLength(1);
});

test('reload during the action: the page comes back clean', async ({ page }) => {
  const s = fresh(); s.checkoutDelay = 2000;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await choose(page, 'premium').click();
  await expect(choose(page, 'premium')).toBeDisabled();
  s.checkoutDelay = 0;
  await page.reload();
  await page.getByRole('radio', { name: 'Plan' }).click(); // the tab is not kept in the URL
  await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();
  await expect(choose(page, 'premium')).toBeEnabled();
  await expect(current(page)).toContainText('Free'); // nothing was charged
});

test('back from a cancelled payment: a calm message, URL cleaned', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/organization?billing=cancel');
  await expect(page.getByText('Payment cancelled, nothing was charged.')).toBeVisible();
  await expect.poll(() => page.url()).not.toContain('billing=');
});

test('non-owner: sees the state, cannot act', async ({ page }) => {
  const s = fresh(); s.role = 'admin';
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Only the organization owner can manage the subscription.')).toBeVisible();
  await expect(page.locator('[data-test^="choose-"]')).toHaveCount(0);
  await expect(seats(page)).toBeDisabled();
});

test('premium gate: a module outside the plan shows a card linking to the plans, a module of the plan shows the screen', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByRole('heading', { name: 'Replay AI summaries' })).toBeVisible();
  await expect(page.getByText('Premium module')).toBeVisible();
  await page.getByRole('link', { name: 'See the plans in Organization, Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();
  await page.getByRole('radio', { name: 'AI' }).click(); // the link must work a second time
  await page.getByRole('link', { name: 'See the plans in Organization, Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Subscription' })).toBeVisible();

  live(s, 'premium', null);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
  await expect(page.getByText('Replay AI summaries').first()).toBeVisible();
});

test('plan cards label the modules without a feature as coming soon, and keep the ones that exist plain', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Extended replay', { exact: true })).toBeVisible();
  await expect(page.getByText('Extended replay (coming soon)')).toHaveCount(0);
  await expect(page.getByText('S3 export (coming soon)')).toBeVisible();
  await expect(page.getByText('Advanced audit log (coming soon)')).toHaveCount(0);
  await expect(page.getByText('Advanced audit log').first()).toBeVisible();
  await expect(page.getByText('Replay AI summaries', { exact: true })).toBeVisible();
  await expect(page.getByText('Organization SSO', { exact: true })).toBeVisible();
  await expect(page.getByText('Replay AI summaries (coming soon)')).toHaveCount(0);
  await expect(page.getByText('Organization SSO (coming soon)')).toHaveCount(0);
});

test('premium gate does not lock anything when billing is off (self-hosted)', async ({ page }) => {
  const s = fresh(); s.billing.enabled = false;
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
});
