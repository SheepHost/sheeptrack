import { expect, test, type Page } from '@playwright/test';

/**
 * The AI session summaries were removed (no Agent SDK): the session page has no summary block and calls no ai-summary route,
 * Organization has no AI tab and calls no /ai route, and the ai_replay module is listed as coming soon in the plans.
 */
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
const session = { id: 'S1', distinctId: 'user_1', environment: 'prod', startedAt: '2026-11-24T10:00:00.000Z', endedAt: '2026-11-24T10:00:05.000Z', durationMs: 5000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 0, hasReplay: true };
const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: session.startedAt, lastTs: session.endedAt };
// Same shape as the server's PLAN_UPCOMING: sold with the plan, not shipped yet.
const PREMIUM_UPCOMING = ['ai_replay', 'alerts', 'scheduled_reports', 'custom_domain'];
const catalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 10000 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' } }, limits: { events_per_month: 1_000_000 }, modules: ['extended_replay', 's3_export'], upcoming: PREMIUM_UPCOMING, projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 } }, limits: {}, modules: ['extended_replay', 's3_export', 'sso', 'audit_log_advanced'], upcoming: [...PREMIUM_UPCOMING, 'custom_roles', 'scim'], projects: null },
  ],
};
const billing = { enabled: true, status: 'none', plan: null, billingPlan: 'free', seats: null, members: 1, invitations: 0, minSeats: 3, pendingChange: null, currentPeriodEnd: null,
  cancelAtPeriodEnd: false, hasCustomer: false, plans: [], modules: [], currency: 'eur', usage: { events: 1, replay_sessions: 0, replay_bytes: 0 }, limits: { events_per_month: 1000 } };

async function mockApi(page: Page, calls: string[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path);
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/auth/config') return reply(200, {});
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/billing/catalog') return reply(200, catalog);
    if (path === '/api/v1/organizations/org-1/billing') return reply(200, billing);
    if (path.endsWith('/sessions/S1')) return reply(200, { session, events: [] });
    if (path.endsWith('/sessions/S1/replay')) return reply(200, [chunk]);
    if (path.endsWith('/replay/0')) return reply(200, []);
    return reply(200, /\/(comments|session-playlists|cohorts|flags|members|invitations|audit)$/.test(path) ? [] : {});
  });
}

test('session page: the player and the comments render, with no AI summary block and no ai-summary call', async ({ page }) => {
  const calls: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockApi(page, calls);
  await page.goto('/sessions/S1');
  await expect(page.locator('iframe.player')).toHaveCount(1);
  await page.getByRole('radio', { name: /^Notes/ }).click(); // the comments sit behind the Notes tab of the side panel
  await expect(page.locator('st-session-comments')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.locator('st-session-ai-summary')).toHaveCount(0);
  await expect(page.getByText(/AI summary|Résumé IA|Generate summary/i)).toHaveCount(0);
  await expect(page.getByText('Premium module')).toHaveCount(0);
  expect(calls.filter((c) => c.includes('ai-summary'))).toEqual([]);
  expect(errors).toEqual([]);
});

test('organization: no AI tab, no /ai call; the plans list the AI summaries as coming soon', async ({ page }) => {
  const calls: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockApi(page, calls);
  await page.goto('/organization');
  await expect(page.getByRole('radio', { name: 'Members' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Usage' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Audit log' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Plan' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'AI', exact: true })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Plan' }).click();
  await expect(page.getByText('Replay AI summaries (coming soon)').first()).toBeVisible();
  await page.waitForTimeout(500);
  expect(calls.filter((c) => /\/ai(\/|$)/.test(c))).toEqual([]);
  expect(errors).toEqual([]);
});
