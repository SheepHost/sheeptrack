import { expect, test, type Page } from '@playwright/test';

/** Session expiry, a failed workspace load, and actions the role cannot use. */
const user = { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' };
const meFor = (role: string) => ({ user, organizations: [{ id: 'org-1', name: 'Test organization', role }], currentOrganizationId: 'org-1', tenancyMode: 'single' });
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {},
};
const web = { pageviews: 10, visitors: 5, sessions: 6, avgSessionSeconds: 30, bounceRate: 0.2, series: [], pages: [], entryPages: [], sources: [], campaigns: [], countries: [], browsers: [], systems: [], platforms: [] };
const experiment = (status: string) => ({
  id: 'exp-1', projectId: 'project-1', flagId: 'f-1', name: 'Checkout test', goal: { kind: 'event', event: 'signup' }, status, startedAt: status === 'draft' ? null : '2026-11-20T10:00:00Z',
  endedAt: null, createdAt: '2026-11-20T10:00:00Z', flag: { id: 'f-1', key: 'checkout', environment: 'dev', variants: null },
});

interface State { role: string; expired: boolean; projectsDown: boolean; expStatus: string; starts: number; skeletonSeen: boolean }
async function mockApi(page: Page, s: State): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/auth/config') return reply(200, { signupAllowed: false, oidcEnabled: false, tenancyMode: 'single' });
    if (path === '/api/v1/auth/login') return reply(200, meFor(s.role));
    if (s.expired) return reply(401, { message: 'Unauthorized' });
    if (path === '/api/v1/me') return reply(200, meFor(s.role));
    if (path === '/api/v1/organizations') return reply(200, meFor(s.role).organizations);
    if (path === '/api/v1/projects') return s.projectsDown ? reply(500, { message: 'boom' }) : reply(200, [project]);
    if (path.endsWith('/analytics/web')) return reply(200, web);
    if (path.endsWith('/analytics/trends')) return reply(200, { buckets: [], series: [] });
    if (path.endsWith('/experiments/exp-1/start')) { s.starts++; s.expStatus = 'running'; return reply(200, experiment('running')); }
    if (path.endsWith('/experiments/exp-1/results')) return reply(200, { status: s.expStatus, frozen: false, analysis: null });
    if (path.endsWith('/experiments')) return reply(200, [experiment(s.expStatus)]);
    return reply(200, []);
  });
}
const state = (over: Partial<State> = {}): State => ({ role: 'owner', expired: false, projectsDown: false, expStatus: 'draft', starts: 0, ...over });

test('session ends while the app is open: a clear message on the login form, and signing in again returns to the same page', async ({ page }) => {
  const s = state();
  await mockApi(page, s);
  await page.goto('/overview');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav).toBeVisible();
  // Let the overview finish loading first: its own requests must not meet the expired session before the click does.
  await expect(page.getByRole('region', { name: 'Key figures' })).toBeVisible();
  s.expired = true; // the server forgets the session
  await nav.getByRole('link', { name: 'Flags and experiments' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Your session has expired' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Your session has expired' })).toHaveCount(1);
  const url = new URL(page.url());
  expect(url.pathname).toBe('/login');
  expect(url.searchParams.get('redirect')).toContain('/flags');
  s.expired = false;
  await page.getByLabel('Email').fill('test@sheeptrack.local');
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/flags/);
});

test('a plain visit to the login page shows no expiry message', async ({ page }) => {
  await mockApi(page, state({ expired: true }));
  await page.goto('/login');
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Your session has expired' })).toHaveCount(0);
});

test('project list failing: Projects and Settings show an error with Retry, not "create your first project" or "no project"', async ({ page }) => {
  const s = state({ projectsDown: true });
  await mockApi(page, s);
  await page.goto('/projects');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('heading', { name: /welcome/i })).toHaveCount(0);
  await page.goto('/settings/keys');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('No project selected')).toHaveCount(0);
  s.projectsDown = false;
  await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Keys', exact: true })).toBeVisible();
});

test('a viewer sees no Start button on a draft experiment; an owner does and can start it', async ({ page }) => {
  const viewer = state({ role: 'viewer' });
  await mockApi(page, viewer);
  await page.goto('/experiments/exp-1');
  await expect(page.getByRole('heading', { name: 'Checkout test' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start' })).toHaveCount(0);

  const owner = state();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, owner);
  await page.goto('/experiments/exp-1');
  await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Start' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(owner.starts).toBe(1);
});