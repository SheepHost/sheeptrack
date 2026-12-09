import { expect, test, type Page, type Route } from '@playwright/test';

/** Deep links across organizations, module gating, Plan confirmation and server refusals, against a fake API (the real server has its own e2e). */
const orgs = [{ id: 'org-1', name: 'Alpha org', role: 'owner' }, { id: 'org-2', name: 'Beta org', role: 'owner' }];
const mk = (id: string, organizationId: string, name: string) => ({
  id, organizationId, name, publicKey: 'pk_' + id, allowedOrigins: [], allowedAppIds: [], timezone: 'UTC', environmentDefault: 'prod', eventSampleRate: 1,
  sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {}, role: 'owner',
});
const projects = [mk('p-a1', 'org-1', 'Alpha site'), mk('p-b1', 'org-2', 'Beta shop'), mk('p-b2', 'org-2', 'Beta blog')];
const GB = 1024 ** 3;
const catalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 10000 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' } }, limits: { events_per_month: 1_000_000 }, modules: ['ai_replay'], projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 } }, limits: { replay_bytes_per_month: 100 * GB }, modules: ['ai_replay', 'sso'], projects: null },
  ],
};

interface Fake {
  session: string; billingOn: boolean; modules: Record<string, boolean>; license: unknown; aiStatus: number; plan: 'free' | 'premium' | 'enterprise'; seats: number | null;
  roleStatus: number; inviteStatus: number; projectStatus: number; calls: { patch: unknown[]; switched: string[] };
}
const fresh = (): Fake => ({
  session: 'org-1', billingOn: false, modules: { ai_replay: false, audit_log_advanced: false }, license: null, aiStatus: 200, plan: 'free', seats: null,
  roleStatus: 200, inviteStatus: 201, projectStatus: 201, calls: { patch: [], switched: [] },
});

async function mockApi(page: Page, s: Fake): Promise<void> {
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const me = () => ({ user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' }, organizations: orgs, currentOrganizationId: s.session, tenancyMode: 'multi' });
    if (path === '/api/v1/me') return reply(200, me());
    if (path === '/api/v1/me/switch-org') { s.session = (req.postDataJSON() as { organizationId: string }).organizationId; s.calls.switched.push(s.session); return reply(200, me()); }
    if (path === '/api/v1/organizations') return reply(200, orgs);
    if (path === '/api/v1/projects' && req.method() === 'POST') return s.projectStatus === 201 ? reply(201, projects[0]) : reply(429, { statusCode: 429, message: 'Project limit reached (1): upgrade to Premium from the billing page', retryAfter: 3600 });
    if (path === '/api/v1/projects') return reply(200, projects.filter((p) => p.organizationId === s.session));
    if (/^\/api\/v1\/organizations\/org-\d$/.test(path)) return reply(200, { id: path.slice(-5), name: 'x', plan: { name: 'Hand plan', limits: { events_per_month: 5 } } });
    if (path.endsWith('/modules')) return reply(200, { modules: s.modules, info: {}, license: s.license });
    if (path.endsWith('/usage')) return reply(200, { period: '2026-12', usage: { events: 1, replay_sessions: 0, replay_bytes: 0, flag_evaluations: 0, projects: 1 }, limits: { events_per_month: 777, projects: 3 }, daily: [] });
    if (path === '/api/v1/billing/catalog') return reply(200, catalog);
    if (path.endsWith('/billing/subscription')) { s.calls.patch.push(req.postDataJSON()); const o = req.postDataJSON() as { plan: 's'; seats?: number }; s.plan = o.plan as never; s.seats = o.seats ?? null; return reply(200, {}); }
    if (path.endsWith('/billing')) {
      return reply(200, { enabled: s.billingOn, status: s.plan === 'free' ? 'none' : 'active', plan: null, billingPlan: s.plan, seats: s.seats, members: 2, invitations: 0, minSeats: 3, pendingChange: null,
        currentPeriodEnd: '2027-01-01T00:00:00Z', cancelAtPeriodEnd: false, hasCustomer: true, plans: [], modules: [], currency: 'eur', usage: { events: 1 }, limits: { events_per_month: 1000 } });
    }
    if (path.endsWith('/audit')) return reply(200, [{ id: 'a1', actor: 'user:user-1', action: 'member.role', target: 'u2', metadata: {}, ts: '2026-12-05T10:00:00Z' }]);
    if (path.endsWith('/ai') && req.method() === 'GET') return s.aiStatus === 200 ? reply(200, { source: null, keyHint: null, setAt: null, model: 'm' }) : reply(402, { statusCode: 402, error: 'module_required', module: 'ai_replay', message: 'no' });
    if (/\/members\/[^/]+$/.test(path) && req.method() === 'PATCH') return s.roleStatus === 200 ? reply(200, {}) : reply(409, { statusCode: 409, message: 'An organization keeps at least one owner' });
    if (path.endsWith('/members')) return reply(200, [{ userId: 'user-1', email: 'me@x.io', name: 'Me', role: 'owner', createdAt: '2026-01-01T00:00:00Z' }, { userId: 'u2', email: 'two@x.io', name: 'Two', role: 'admin', createdAt: '2026-01-01T00:00:00Z' }]);
    if (path.endsWith('/invitations') && req.method() === 'POST') return reply(402, { statusCode: 402, error: 'seats_exhausted', seats: 3, message: 'seats' });
    return reply(200, []);
  });
}

test.describe('deep links', () => {
  test('a project of another organization: the link opens that organization with that project', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/overview?org=org-2&project=p-b2');
    await expect(page.getByRole('combobox', { name: 'Project' })).toContainText('Beta blog');
    await expect(page.getByRole('combobox', { name: 'Organization' })).toContainText('Beta org');
    expect(page.url()).toContain('project=p-b2');
    expect(page.url()).toContain('org=org-2');
    await expect(page.locator('[data-test="link-miss"]')).toHaveCount(0);
    expect(s.session).toBe('org-2');
  });

  test('a project that is not in the named organization: a clear notice, the first project of that organization, never a mix', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/overview?org=org-1&project=p-b2');
    const note = page.locator('[data-test="link-miss"]');
    await expect(note).toContainText('not in Alpha org');
    await expect(note).toContainText('Alpha site');
    await expect(page.getByRole('combobox', { name: 'Project' })).toContainText('Alpha site');
    expect(page.url()).not.toContain('p-b2');
    await note.getByRole('button', { name: 'Close' }).click();
    await expect(note).toHaveCount(0);
  });

  test('an organization the user is not in is said, not silently replaced', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/overview?org=org-ghost');
    await expect(page.locator('[data-test="link-miss"]')).toContainText('not a member');
    await expect(page.getByRole('combobox', { name: 'Organization' })).toContainText('Alpha org');
  });
});

test.describe('modules and audit log', () => {
  test('the base audit log is shown without the advanced module', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/organization');
    await page.getByRole('radio', { name: 'Audit log' }).click();
    await expect(page.getByRole('cell', { name: 'member.role' })).toBeVisible();
    await expect(page.locator('st-premium-gate')).toHaveCount(0);
  });

  test('self-hosted without a licence: the AI tab explains it is a licence matter, with no link to a plan', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/organization');
    await page.getByRole('radio', { name: 'AI' }).click();
    await expect(page.locator('[data-test="gate-licence"]')).toContainText('licence key');
    await expect(page.getByRole('link', { name: /plans/i })).toHaveCount(0);
    s.license = { status: 'expired', expiresAt: '2026-01-01T00:00:00Z' };
    await page.reload();
    await page.getByRole('radio', { name: 'AI' }).click();
    await expect(page.locator('[data-test="gate-licence"]')).toContainText('expired');
  });

  test('hosted: the lock points to the plan; a module that is on shows its content', async ({ page }) => {
    const s = fresh(); s.billingOn = true; await mockApi(page, s);
    await page.goto('/organization');
    await page.getByRole('radio', { name: 'AI' }).click();
    await expect(page.getByRole('link', { name: /plans/i })).toBeVisible();
    s.modules.ai_replay = true;
    await page.reload();
    await page.getByRole('radio', { name: 'AI' }).click();
    await expect(page.getByLabel('Anthropic API key').or(page.getByPlaceholder('sk-ant-…')).first()).toBeVisible();
    await expect(page.locator('st-premium-gate section.gate')).toHaveCount(0);
  });

  test('a 402 module_required from the server locks the module even if the list said it was on', async ({ page }) => {
    const s = fresh(); s.modules.ai_replay = true; s.aiStatus = 402; await mockApi(page, s);
    await page.goto('/organization');
    await page.getByRole('radio', { name: 'AI' }).click();
    await expect(page.locator('st-premium-gate section.gate')).toBeVisible();
  });
});

test.describe('Plan page', () => {
  test('without billing the card shows the limits the server really applies, not the hand-written plan row', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/organization?tab=plan');
    const card = page.locator('[data-test="plan-card"]');
    await expect(card).toContainText('777');
    await expect(card).not.toContainText('Hand plan limit');
  });

  test('billed: no second plan card, the currency is fixed once subscribed, and a charged change asks first', async ({ page }) => {
    const s = fresh(); s.billingOn = true; s.plan = 'premium'; await mockApi(page, s);
    await page.goto('/organization?tab=plan');
    await expect(page.locator('[data-test="plan-card"]')).toHaveCount(0);
    await expect(page.locator('[data-test="currency-fixed"]')).toContainText('EUR');
    await expect(page.getByRole('combobox', { name: 'Currency' })).toHaveCount(0);

    await page.locator('[data-test="choose-enterprise"]').click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText('invoiced at once');
    await expect(sheet).toContainText('44.97');
    expect(s.calls.patch).toEqual([]);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    expect(s.calls.patch).toEqual([]);

    await page.locator('[data-test="choose-enterprise"]').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Change and pay now' }).click();
    await expect.poll(() => s.calls.patch.length).toBe(1);
    expect(s.calls.patch[0]).toEqual({ plan: 'enterprise', currency: 'eur', seats: 3 });

    // Back to Premium is a downgrade, applied at the period end: no payment question.
    await expect(page.locator('[data-test="choose-premium"]')).toBeEnabled();
    await page.locator('[data-test="choose-premium"]').click();
    await expect.poll(() => s.calls.patch.length).toBe(2);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('server refusals', () => {
  test('last owner: the role change says why', async ({ page }) => {
    const s = fresh(); s.roleStatus = 409; await mockApi(page, s);
    await page.goto('/organization');
    await page.locator('select.sel').first().selectOption('admin');
    await expect(page.getByText('keeps at least one owner').first()).toBeVisible();
  });

  test('no seat left: the invitation says so', async ({ page }) => {
    const s = fresh(); await mockApi(page, s);
    await page.goto('/organization');
    await page.getByRole('button', { name: 'Invite' }).first().click();
    await page.getByLabel('Email').fill('new@x.io');
    await page.getByRole('button', { name: /Send/ }).click();
    await expect(page.getByText('seats are in use')).toBeVisible();
  });

  test('project limit: creating a project says the plan limit is reached', async ({ page }) => {
    const s = fresh(); s.projectStatus = 429; await mockApi(page, s);
    await page.goto('/projects');
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByLabel('Name').fill('Another');
    await page.getByRole('button', { name: 'Create and install' }).click();
    await expect(page.getByText("project limit is reached")).toBeVisible();
  });
});
