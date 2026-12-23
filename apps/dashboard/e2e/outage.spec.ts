import { expect, test, type Page } from '@playwright/test';

/** A server outage is not a sign-out and not "you have no project". */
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
const web = { pageviews: 10, visitors: 5, sessions: 6, avgSessionSeconds: 30, bounceRate: 0.2, series: [], pages: [], entryPages: [], sources: [], campaigns: [], countries: [], browsers: [], systems: [], platforms: [] };

async function mockApi(page: Page, down: { me: boolean; projects: number }): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return down.me ? reply(503, { message: 'down' }) : reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return down.projects > 0 ? (down.projects--, reply(500, { message: 'boom' })) : reply(200, [project]);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path.endsWith('/analytics/web')) return reply(200, web);
    if (path.endsWith('/analytics/trends')) return reply(200, { interval: 'day', buckets: ['2026-11-24T00:00:00'], series: [{ id: 'A', label: 'A', data: [5], total: 5 }, { id: 'B', label: 'B', data: [10], total: 10 }, { id: 'C', label: 'C', data: [1], total: 1 }] });
    return reply(200, []);
  });
}

test('/me down: a retry screen (not the login form); Retry goes to the page that was asked for once the server is back', async ({ page }) => {
  const down = { me: true, projects: 0 };
  await mockApi(page, down);
  await page.goto('/overview?range=30d');
  await expect(page.getByRole('heading', { name: 'Server unreachable' })).toBeVisible();
  expect(page.url()).toContain('/unavailable');
  await expect(page.getByLabel(/password/i)).toHaveCount(0);
  down.me = false; // the server is back
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('st-stat').first()).toBeVisible();
  expect(page.url()).toContain('/overview');
  expect(page.url()).toContain('range=30d');
});

test('/me still down: Retry stays on the retry screen, still not the login form', async ({ page }) => {
  await mockApi(page, { me: true, projects: 0 });
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Server unreachable' })).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Server unreachable' })).toBeVisible();
  expect(page.url()).toContain('/unavailable');
});

test('project list failing: an error with a retry, no redirect to "create a project"', async ({ page }) => {
  await mockApi(page, { me: false, projects: 1 });
  await page.goto('/overview');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  expect(page.url()).not.toContain('/projects');
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('st-stat').first()).toBeVisible();
});

/** After an update the server answers the old file names with the dashboard's own page. */
async function breakPages(page: Page, broken: { on: boolean; loads: number }): Promise<void> {
  page.on('load', () => broken.loads++);
  await page.route('**/*.js', (route) => (broken.on
    ? route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' })
    : route.continue()));
}

test('a page whose file is gone after an update: the click loads the new version at the address asked for', async ({ page }) => {
  await mockApi(page, { me: false, projects: 0 });
  await page.goto('/overview?range=30d');
  await expect(page.locator('st-stat').first()).toBeVisible();
  const broken = { on: true, loads: 0 };
  await breakPages(page, broken);
  page.once('framenavigated', () => { broken.on = false; }); // the reload gets the new files
  await page.getByRole('link', { name: 'Cohorts', exact: true }).first().click();
  await expect(page).toHaveURL(/\/cohorts/);
  await expect(page.getByRole('heading', { level: 1, name: 'Cohorts', exact: true })).toBeVisible();
  await expect(page.getByText('This page did not load.')).toHaveCount(0);
});

test('a page whose file is still missing after the reload: a message and a button, not a blank window', async ({ page }) => {
  await mockApi(page, { me: false, projects: 0 });
  await page.addInitScript(() => sessionStorage.setItem('st.reloaded', String(Date.now()))); // already reloaded a moment ago
  await page.goto('/overview?range=30d');
  await expect(page.locator('st-stat').first()).toBeVisible();
  const broken = { on: true, loads: 0 };
  await breakPages(page, broken);
  await page.getByRole('link', { name: 'Cohorts', exact: true }).first().click();
  await expect(page.getByRole('alert').filter({ hasText: 'This page did not load.' })).toBeVisible();
  expect(broken.loads).toBe(0);
  broken.on = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Cohorts', exact: true })).toBeVisible();
});
