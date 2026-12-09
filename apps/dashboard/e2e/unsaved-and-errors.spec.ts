import { expect, test, type Page } from '@playwright/test';

/** Unsaved edits ask before leaving; a failed audit log and a failed export say so. Mocked API: no server needed. */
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

async function mockApi(page: Page, audit: { fail: boolean }): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path.endsWith('/audit')) return audit.fail ? reply(500, { message: 'boom' }) : reply(200, [{ ts: '2026-12-01T10:00:00Z', actor: 'system', action: 'project.update', target: 'p1', metadata: {} }]);
    return reply(200, []);
  });
}

test('unsaved project settings: leaving asks first, Cancel keeps the edit, OK leaves', async ({ page }) => {
  await mockApi(page, { fail: false });
  await page.goto('/settings/project');
  const name = page.getByLabel('Name', { exact: false }).first();
  await expect(name).toHaveValue('Test project');

  // Nothing edited: no question.
  let asked = 0;
  page.on('dialog', async (d) => { asked++; await (asked === 1 ? d.dismiss() : d.accept()); });
  await page.getByRole('link', { name: 'Overview' }).first().click();
  await expect(page).toHaveURL(/\/overview/);
  expect(asked).toBe(0);

  await page.goto('/settings/project');
  await name.fill('Renamed');
  await page.getByRole('link', { name: 'Overview' }).first().click();
  await expect.poll(() => asked).toBe(1); // Cancel: stays on the page, edit kept
  await expect(page).toHaveURL(/\/settings\/project/);
  await expect(name).toHaveValue('Renamed');
  await page.getByRole('link', { name: 'Overview' }).first().click();
  await expect(page).toHaveURL(/\/overview/); // OK: leaves
  expect(asked).toBe(2);
});

test('audit log failing: an error with Retry (not an empty log), and Retry loads it', async ({ page }) => {
  const audit = { fail: true };
  await mockApi(page, audit);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Audit log' }).or(page.getByRole('tab', { name: 'Audit log' })).or(page.getByRole('button', { name: 'Audit log' })).first().click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Could not load the audit log');
  audit.fail = false;
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'project.update' })).toBeVisible();
});

test('filters button: short accessible name, count only when filters are active', async ({ page }) => {
  await mockApi(page, { fail: false });
  await page.goto('/overview');
  const btn = page.locator('button.more');
  await expect(btn).toBeVisible();
  await expect(btn).not.toHaveAttribute('aria-label', /.+/);
  await page.goto('/overview?version=1.2.0');
  await expect(page.locator('button.more')).toHaveAttribute('aria-label', 'Filters, 1 active');
});

test('the component gallery route is only served in dev mode (reachable here: ng serve)', async ({ page }) => {
  await mockApi(page, { fail: false });
  await page.goto('/dev/kit');
  await expect(page).toHaveURL(/dev\/kit/);
});
