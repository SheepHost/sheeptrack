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
const catalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'], free: { projects: 1, limits: {} },
  project: { prices: { eur: { unitAmount: 900, interval: 'month' } }, limitsPerProject: { events_per_month: 100000 } },
  modules: [
    { key: 'ai_replay', name: 'Replay AI summaries', description: 'A summary of every session.', prices: { eur: { unitAmount: 2900 }, usd: { unitAmount: 3200 } } },
    { key: 'sso', name: 'Organization SSO', description: 'Sign in with your identity provider.', prices: { eur: { unitAmount: 4900 } } },
  ],
};

interface Fake {
  billing: Record<string, unknown>;
  catalogStatus: number; billingStatus: number; checkoutStatus: number; checkoutDelay: number; role: string;
  calls: { checkout: unknown[]; patch: unknown[]; portal: number };
}
const fresh = (): Fake => ({
  billing: { enabled: true, status: 'none', plan: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, hasCustomer: false, plans: [], paidProjects: 0, modules: [], currency: 'eur',
    usage: { events: 900, replay_sessions: 10, replay_bytes: 2 * 1024 ** 3 }, limits: { events_per_month: 1000, replay_bytes_per_month: 4 * 1024 ** 3 } },
  catalogStatus: 200, billingStatus: 200, checkoutStatus: 200, checkoutDelay: 0, role: 'owner', calls: { checkout: [], patch: [], portal: 0 },
});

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
    if (path.endsWith('/billing/subscription')) { s.calls.patch.push(req.postDataJSON()); Object.assign(s.billing, req.postDataJSON()); return reply(200, {}); }
    if (path.endsWith('/billing/portal')) { s.calls.portal++; return reply(200, { url: '/stripe-fake?portal=1' }); }
    if (path.endsWith('/ai')) return reply(200, { source: null, keyHint: null, setAt: null, model: 'm' });
    return reply(200, []);
  });
}

const total = (page: Page) => page.locator('[data-test="total"]');
const subscribe = (page: Page) => page.getByRole('button', { name: /^(Subscribe|Change subscription)$/ });
const moreProjects = (page: Page) => page.getByRole('button', { name: 'One paid project more' });

test('full journey: usage bars, live total, checkout, back from Stripe', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('heading', { name: 'This month\'s usage' })).toBeVisible();
  const bars = page.getByRole('progressbar');
  await expect(bars).toHaveCount(2); // replay sessions have no limit: no bar
  await expect(bars.first()).toHaveAttribute('aria-valuenow', '90');
  await expect(page.getByText('10 / No limit')).toBeVisible();
  await expect(subscribe(page)).toBeDisabled(); // 0 paid project, no module
  await expect(total(page)).toContainText('0');

  await moreProjects(page).click(); await moreProjects(page).click();
  await expect(total(page)).toContainText('18'); // 2 x 9 EUR
  await page.getByRole('switch', { name: 'Replay AI summaries' }).click();
  await expect(total(page)).toContainText('47');
  await expect(total(page)).toContainText('€');

  await subscribe(page).click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toEqual([{ currency: 'eur', paidProjects: 2, modules: ['ai_replay'] }]);

  // Back from Stripe: the webhook has run.
  Object.assign(s.billing, { status: 'active', hasCustomer: true, paidProjects: 2, modules: ['ai_replay'], currentPeriodEnd: '2027-01-01T00:00:00Z' });
  await page.goto('/organization?billing=success');
  await expect(page.getByText(/subscription is active|Thank you|Merci/i).first()).toBeVisible();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect.poll(() => page.url()).not.toContain('billing=');
  await expect(subscribe(page)).toBeDisabled(); // nothing changed
  await moreProjects(page).click();
  await subscribe(page).click();
  await expect(page.getByText('Subscription updated.')).toBeVisible();
  expect(s.calls.patch).toEqual([{ currency: 'eur', paidProjects: 3, modules: ['ai_replay'] }]);
  await page.getByRole('button', { name: 'Manage subscription and invoices' }).click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.portal).toBe(1);
});

test('a currency with no price for the selection blocks the purchase', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/organization?tab=plan');
  await moreProjects(page).click();
  await page.getByLabel('Currency').selectOption('usd');
  await expect(total(page)).toHaveText('—');
  await expect(page.getByRole('alert').filter({ hasText: 'No price in usd' })).toBeVisible();
  await expect(subscribe(page)).toBeDisabled();
  await page.getByLabel('Currency').selectOption('eur');
  await expect(subscribe(page)).toBeEnabled();
});

test('a load error is readable and Retry recovers', async ({ page }) => {
  const s = fresh(); s.billingStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load the subscription.' })).toBeVisible();
  s.billingStatus = 200;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Your subscription' })).toBeVisible();
});

test('a catalog error is also a retry screen', async ({ page }) => {
  const s = fresh(); s.catalogStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load the subscription.' })).toBeVisible();
});

test('billing off: a plain message, no form', async ({ page }) => {
  const s = fresh(); s.billing.enabled = false;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await expect(page.getByText('Online billing is not enabled on this instance.')).toBeVisible();
  await expect(subscribe(page)).toHaveCount(0);
});

test('checkout 500: error toast, nothing stuck, the button works again', async ({ page }) => {
  const s = fresh(); s.checkoutStatus = 500;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await moreProjects(page).click();
  await subscribe(page).click();
  await expect(page.getByText('The operation failed. Nothing was charged. Try again.')).toBeVisible();
  await expect(subscribe(page)).toBeEnabled();
  s.checkoutStatus = 200;
  await subscribe(page).click();
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toHaveLength(2);
});

test('double click: one single checkout call', async ({ page }) => {
  const s = fresh(); s.checkoutDelay = 600;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await moreProjects(page).click();
  await subscribe(page).dblclick();
  await expect(subscribe(page)).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByRole('heading', { name: 'Fake Stripe' })).toBeVisible();
  expect(s.calls.checkout).toHaveLength(1);
});

test('reload during the action: the page comes back clean', async ({ page }) => {
  const s = fresh(); s.checkoutDelay = 2000;
  await mockApi(page, s);
  await page.goto('/organization?tab=plan');
  await moreProjects(page).click();
  await subscribe(page).click();
  await expect(subscribe(page)).toHaveAttribute('aria-busy', 'true');
  s.checkoutDelay = 0;
  await page.reload();
  await page.getByRole('radio', { name: 'Plan' }).click(); // the tab is not kept in the URL
  await expect(page.getByRole('heading', { name: 'Your subscription' })).toBeVisible();
  await expect(subscribe(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(total(page)).toContainText('0'); // the draft is not kept across a reload, nothing is charged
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
  await expect(subscribe(page)).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Replay AI summaries' })).toBeDisabled();
});

test('premium gate: a module that was not bought shows a card linking to the plan, a bought one shows the screen', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByRole('heading', { name: 'Replay AI summaries' })).toBeVisible();
  await expect(page.getByText('Premium module')).toBeVisible();
  await page.getByRole('link', { name: 'Turn on this module in Organization, Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Your subscription' })).toBeVisible();
  await page.getByRole('radio', { name: 'AI' }).click(); // the link must work a second time
  await page.getByRole('link', { name: 'Turn on this module in Organization, Plan' }).click();
  await expect(page.getByRole('heading', { name: 'Your subscription' })).toBeVisible();

  s.billing.modules = ['ai_replay'];
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
  await expect(page.getByText('Replay AI summaries').first()).toBeVisible();
});

test('premium gate does not lock anything when billing is off (self-hosted)', async ({ page }) => {
  const s = fresh(); s.billing.enabled = false;
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'AI' }).click();
  await expect(page.getByText('Premium module')).toHaveCount(0);
});
