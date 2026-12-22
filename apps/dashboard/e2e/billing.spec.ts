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
// Sold with the plan but not shipped yet: the server sends them as `upcoming` (PLAN_UPCOMING).
const PREMIUM_UPCOMING = ['alerts', 'scheduled_reports', 'custom_domain'];
const catalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 10000, replay_sessions_per_month: 100, replay_bytes_per_month: 512 * 1024 ** 2 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' } },
      limits: { events_per_month: 1_000_000, replay_sessions_per_month: 2000, replay_bytes_per_month: 20 * GB }, modules: ['extended_replay', 's3_export', 'ai_replay'], upcoming: PREMIUM_UPCOMING, projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 }, usd: { unitAmount: 1599, interval: 'month', perSeat: true, minSeats: 3 } },
      limits: { events_per_month: 5_000_000, replay_sessions_per_month: 10_000, replay_bytes_per_month: 100 * GB }, modules: ['extended_replay', 's3_export', 'ai_replay', 'sso', 'audit_log_advanced'], upcoming: [...PREMIUM_UPCOMING, 'custom_roles', 'scim'], projects: null },
  ],
};

interface Fake {
  billing: Record<string, unknown>;
  catalogStatus: number; billingStatus: number; checkoutStatus: number; patchStatus: number; checkoutDelay: number; role: string;
  calls: { checkout: unknown[]; patch: unknown[]; portal: number };
  /** Set: the change waits for a card confirmation (3-D Secure) and PATCH answers this Stripe invoice page; nothing changes here. */
  patchUrl?: string;
  patchMessage?: string;
}
const fresh = (): Fake => ({
  billing: { enabled: true, status: 'none', plan: null, billingPlan: 'free', seats: null, members: 2, invitations: 0, minSeats: 3, pendingChange: null, currentPeriodEnd: null,
    cancelAtPeriodEnd: false, hasCustomer: false, plans: [], modules: [], currency: 'eur',
    usage: { events: 900, replay_sessions: 10, replay_bytes: 256 * 1024 ** 2 }, limits: { events_per_month: 1000, replay_bytes_per_month: 512 * 1024 ** 2 } },
  catalogStatus: 200, billingStatus: 200, checkoutStatus: 200, patchStatus: 200, checkoutDelay: 0, role: 'owner', calls: { checkout: [], patch: [], portal: 0 },
});
const live = (s: Fake, plan: 'starter' | 'premium' | 'enterprise', seats: number | null, extra: Record<string, unknown> = {}) =>
  Object.assign(s.billing, { status: 'active', hasCustomer: true, billingPlan: plan, seats, currentPeriodEnd: '2027-01-01T00:00:00Z', modules: plan === 'starter' ? [] : plan === 'premium' ? ['extended_replay', 's3_export'] : ['extended_replay', 's3_export', 'sso', 'audit_log_advanced'], ...extra });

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
      if (s.patchStatus !== 200) return reply(s.patchStatus, { statusCode: s.patchStatus, message: s.patchMessage ?? 'Cannot go below 4 seats: the organization has 4 members.' });
      if (s.patchUrl) return reply(200, { url: s.patchUrl });
      const o = req.postDataJSON() as { plan: 'starter' | 'premium' | 'enterprise'; seats?: number };
      live(s, o.plan, o.plan === 'enterprise' ? o.seats ?? 3 : null, { cancelAtPeriodEnd: false, pendingChange: null });
      return reply(200, {});
    }
    if (path.endsWith('/billing/portal')) { s.calls.portal++; return reply(200, { url: '/stripe-fake?portal=1' }); }
    if (path.endsWith('/modules')) {
      const owned = (s.billing.modules as string[]) ?? [];
      return reply(200, { modules: Object.fromEntries(['extended_replay', 's3_export', 'sso', 'audit_log_advanced'].map((k) => [k, !s.billing.enabled || owned.includes(k)])), info: {}, license: null });
    }
    return reply(200, []);
  });
}

const total = (page: Page) => page.locator('[data-test="total"]');
const seats = (page: Page) => page.locator('[data-test="seats"]');
const choose = (page: Page, plan: 'starter' | 'premium' | 'enterprise') => page.locator(`[data-test="choose-${plan}"]`);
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

test('cancel with a decrease scheduled: resume sends the scheduled plan or seats, so the decrease stays', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 8, { cancelAtPeriodEnd: true, pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await page.locator('[data-test="resume"]').click();
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'premium', currency: 'eur' }]);

  const t = fresh(); live(t, 'enterprise', 8, { cancelAtPeriodEnd: true, pendingChange: { plan: 'enterprise', seats: 5, effectiveAt: '2027-01-01T00:00:00Z' } });
  await page.unrouteAll({ behavior: 'wait' });
  await mockApi(page, t);
  await page.goto('/organization?tab=plan');
  await page.locator('[data-test="resume"]').click();
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(t.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 5 }]);
});

test('a price taken off sale with none left in the subscription currency: the plan held can still change seats or be kept', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { currency: 'gbp' });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.locator('[data-test="price-enterprise"]')).toHaveText('Your current price');
  await expect(page.locator('[data-test="plan-enterprise"]').getByRole('alert')).toHaveCount(0);
  await expect(page.locator('[data-test="plan-premium"]').getByRole('alert')).toContainText('No price in gbp');
  await expect(choose(page, 'premium')).toBeDisabled();
  await expect(choose(page, 'enterprise')).toHaveText('Current plan');
  await page.getByRole('button', { name: 'One seat more' }).click();
  await expect(choose(page, 'enterprise')).toBeEnabled();
  await choose(page, 'enterprise').click();
  await expect(page.getByRole('dialog')).toContainText('at the price of your current Enterprise subscription');
  await payNow(page);
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'gbp', seats: 6 }]);

  // Fewer seats scheduled: "Keep" stays available without a catalog price.
  const t = fresh(); live(t, 'enterprise', 5, { currency: 'gbp', pendingChange: { plan: 'enterprise', seats: 3, effectiveAt: '2027-01-01T00:00:00Z' } });
  await page.unrouteAll({ behavior: 'wait' });
  await mockApi(page, t);
  await page.goto('/organization?tab=plan');
  await expect(choose(page, 'enterprise')).toHaveText('Keep Enterprise');
  await choose(page, 'enterprise').click();
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(t.calls.patch).toEqual([{ plan: 'enterprise', currency: 'gbp', seats: 5 }]);

  // Premium scheduled: the subscription line is on Premium, so Enterprise has no price to keep and stays blocked.
  const u = fresh(); live(u, 'enterprise', 5, { currency: 'gbp', pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
  await page.unrouteAll({ behavior: 'wait' });
  await mockApi(page, u);
  await page.goto('/organization?tab=plan');
  await expect(choose(page, 'enterprise')).toBeDisabled();
  await expect(page.locator('[data-test="plan-enterprise"]').getByRole('alert')).toContainText('No price in gbp');
});

test('a downgrade that is announced for the period end shows the pending change', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.locator('[data-test="pending"]')).toContainText('moves to Premium');
});

test('after a decrease, choosing the paid plan again keeps it with no charge and the pending change goes away', async ({ page }) => {
  const s = fresh(); live(s, 'enterprise', 5, { pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(choose(page, 'enterprise')).toHaveText('Keep Enterprise');
  await expect(page.locator('[data-test="keep-note"]')).toContainText('nothing is charged');
  await choose(page, 'enterprise').click(); // already paid: no confirmation sheet
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 5 }]);
  await expect(page.locator('[data-test="pending"]')).toHaveCount(0);
  await expect(choose(page, 'enterprise')).toHaveText('Current plan');
  await expect(choose(page, 'enterprise')).toBeDisabled();
});

test('3-D Secure: an upgrade whose payment needs a confirmation sends the owner to the Stripe invoice page; the plan is not shown as changed', async ({ page }) => {
  const s = fresh(); live(s, 'premium', null);
  s.patchUrl = 'https://invoice.stripe.com/i/inv_test';
  await page.route('https://invoice.stripe.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Fake Stripe invoice</h1>' }));
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await choose(page, 'enterprise').click();
  await payNow(page);
  await expect(page.getByRole('heading', { name: 'Fake Stripe invoice' })).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'enterprise', currency: 'eur', seats: 3 }]);
  // Back without paying: still Premium.
  await page.goto('/organization?tab=plan');
  await expect(current(page)).toContainText('Premium');
  await expect(choose(page, 'enterprise')).toHaveText('Upgrade to Enterprise');
});

test('a refused or unconfirmed payment shows the server explanation and changes nothing', async ({ page }) => {
  const s = fresh(); live(s, 'premium', null);
  s.patchStatus = 402;
  s.patchMessage = 'The payment of this change needs a confirmation: complete it from the billing portal (open invoices)';
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await choose(page, 'enterprise').click();
  await payNow(page);
  await expect(page.getByText(s.patchMessage)).toBeVisible();
  await expect(current(page)).toContainText('Premium');
  await expect(choose(page, 'enterprise')).toBeEnabled();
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

test('premium gate: a module outside the plan shows a locked card next to the basic log, a module of the plan shows the screen', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Audit log' }).click();
  await expect(page.locator('[data-test="audit-locked"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Advanced audit log' })).toBeVisible();
  await expect(page.getByText('Premium module')).toBeVisible();

  live(s, 'enterprise', 3);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Audit log' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
  await expect(page.locator('[data-test="audit-locked"]')).toHaveCount(0);
});

test('plan cards list the shipped modules as plain items and the sold-but-not-shipped ones as coming soon', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Extended replay', { exact: true })).toBeVisible();
  await expect(page.getByText('Extended replay (coming soon)')).toHaveCount(0);
  await expect(page.getByText('S3 export (coming soon)')).toHaveCount(0);
  await expect(page.getByText('S3 export', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Advanced audit log (coming soon)')).toHaveCount(0);
  await expect(page.getByText('Advanced audit log').first()).toBeVisible();
  const premium = page.locator('[data-test="plan-premium"]');
  const enterprise = page.locator('[data-test="plan-enterprise"]');
  await expect(premium.getByText('Replay AI summaries', { exact: true })).toBeVisible(); // shipped with Premium
  await expect(page.getByText('Replay AI summaries (coming soon)')).toHaveCount(0);
  await expect(premium.locator('[data-test="upcoming-alerts"]')).toHaveText('Alerts (coming soon)');
  await expect(premium.locator('[data-test^="upcoming-"]')).toHaveCount(3);
  // Enterprise says "everything in Premium, plus": only its own coming-soon modules, not Premium's again.
  await expect(enterprise.locator('[data-test="upcoming-alerts"]')).toHaveCount(0);
  await expect(enterprise.locator('[data-test="upcoming-scim"]')).toHaveText('SCIM provisioning (coming soon)');
  await expect(enterprise.locator('[data-test^="upcoming-"]')).toHaveCount(2);
  await expect(page.locator('[data-test="plan-free"] [data-test^="upcoming-"]')).toHaveCount(0);
  await expect(page.locator('[data-test="planned-modules"]')).toContainText('Alerts');
  await expect(page.locator('[data-test="planned-modules"]')).toContainText('SCIM provisioning');
  await expect(page.locator('[data-test="planned-modules"]')).not.toContainText('AI summaries');
  await expect(page.getByText('Organization SSO', { exact: true })).toBeVisible();
  await expect(page.getByText('Organization SSO (coming soon)')).toHaveCount(0);
});

test('a server that sends no upcoming list (older version) shows no coming-soon line and no planned note', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.route('**/api/v1/billing/catalog', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ...catalog, plans: catalog.plans.map(({ upcoming: _drop, ...p }) => p) }),
  }));
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Extended replay', { exact: true })).toBeVisible();
  await expect(page.locator('[data-test^="upcoming-"]')).toHaveCount(0);
  await expect(page.locator('[data-test="planned-modules"]')).toHaveCount(0);
});

const STARTER = { key: 'starter', name: 'Starter', prices: { eur: { unitAmount: 899, interval: 'month' } }, limits: { events_per_month: 250_000, replay_sessions_per_month: 500, replay_bytes_per_month: 5 * GB }, modules: [], upcoming: [], projects: 5 };
async function withStarter(page: Page, s: Fake) {
  await mockApi(page, s);
  await page.route('**/api/v1/billing/catalog', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ ...catalog, plans: [catalog.plans[0], STARTER, ...catalog.plans.slice(1)] }),
  }));
}

test('four plans: Starter is bought, then upgraded to Premium, then planned again for the period end', async ({ page }) => {
  const s = fresh();
  await withStarter(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.locator('article[data-test^="plan-"] h4')).toHaveText(['Free', 'Starter', 'Premium', 'Enterprise']);
  const starter = page.locator('[data-test="plan-starter"]');
  await expect(starter).toContainText('8.99');
  await expect(starter).toContainText('5 projects');
  await expect(starter).toContainText('250,000 events per month');
  await expect(starter).toContainText('No premium module');
  await choose(page, 'starter').click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toEqual([{ plan: 'starter', currency: 'eur' }]);

  live(s, 'starter', null, { projectLimit: 5, usage: { events: 900, replay_sessions: 10, replay_bytes: 0, projects: 5 } });
  await page.goto('/organization?tab=plan');
  await expect(current(page)).toContainText('Starter');
  await expect(page.getByText('5 / 5')).toBeVisible();
  await expect(page.locator('[data-test="projects-over"]')).toHaveCount(0);
  await choose(page, 'premium').click();
  await expect(page.getByRole('dialog')).toContainText('Premium costs');
  s.billing.projectLimit = null; s.billing.usage = { events: 900, replay_sessions: 10, replay_bytes: 0, projects: 7 };
  await payNow(page);
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ plan: 'premium', currency: 'eur' }]);
  await expect(page.locator('[data-test="projects-note-starter"]')).toContainText('Your 7 projects will keep working on the Starter plan');

  s.billing.pendingChange = { plan: 'starter', seats: null, effectiveAt: '2027-01-01T00:00:00Z' };
  await page.goto('/organization?tab=plan');
  await expect(choose(page, 'starter')).toHaveText('Planned');
  await expect(choose(page, 'starter')).toBeDisabled();
  await expect(choose(page, 'premium')).toHaveText('Keep Premium');
});

test('more projects than the plan includes: a calm notice on the Plan tab', async ({ page }) => {
  const s = fresh(); live(s, 'starter', null, { projectLimit: 5, usage: { events: 0, replay_sessions: 0, replay_bytes: 0, projects: 7 } });
  await withStarter(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.locator('[data-test="projects-over"]')).toHaveText('You have 7 projects and your plan includes 5. They all keep working. To create another one, delete projects or choose a larger plan.');
});

for (const [width, columns] of [[1440, 4], [900, 2], [390, 1]] as const) {
  test(`four plan cards at ${width} px: ${columns} per row, nothing runs off the screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await withStarter(page, fresh());
    await page.goto('/organization?tab=plan');
    const cards = page.locator('article[data-test^="plan-"]');
    await expect(cards).toHaveCount(4);
    const boxes = await cards.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), right: r.right, over: e.scrollWidth > e.clientWidth }; }));
    expect(boxes.filter((b) => b.top === boxes[0].top)).toHaveLength(columns);
    expect(boxes.every((b) => b.right <= width && !b.over)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('premium gate does not lock anything when billing is off (self-hosted)', async ({ page }) => {
  const s = fresh(); s.billing.enabled = false;
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Audit log' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
});
