import { expect, test, type Page } from '@playwright/test';

/** Deleting a flag that is still used: the server answers 409 with what uses it, and the editor says so instead of a generic error. */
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
const flag = {
  id: 'A', projectId: 'project-1', key: 'parent-flag', environment: 'dev', version: 1, updatedAt: '2026-11-24T10:00:00Z', updatedBy: null, effectiveActive: true,
  name: 'Parent', description: '', active: true, filters: [], rolloutPercent: 100, variants: null, payloads: null, serverOnly: false, scheduleOn: null, scheduleOff: null, dependsOn: null,
};

async function mockApi(page: Page, deletes: { status: number; body?: unknown }[], calls: string[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/flags') body = [flag];
    else if (path === '/api/v1/projects/project-1/flags/A') {
      if (req.method() === 'DELETE') {
        calls.push('DELETE');
        const next = deletes.shift() ?? { status: 204 };
        await route.fulfill({ status: next.status, contentType: 'application/json', body: next.body === undefined ? '' : JSON.stringify(next.body) });
        return;
      }
      body = flag;
    } else if (/\/(cohorts|funnels|retention|paths|events|sessions|dashboards|experiments)$/.test(path)) body = [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

async function confirmDelete(page: Page): Promise<void> {
  await expect(page.getByRole('dialog')).toHaveCount(0); // the previous sheet has finished closing
  await page.getByRole('button', { name: 'Delete flag' }).click();
  await page.getByRole('textbox', { name: /parent-flag/ }).fill('parent-flag');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete flag' }).click();
}

test('a refused delete lists the flags and running experiments that use the flag, and the flag stays open', async ({ page }) => {
  const calls: string[] = [];
  await mockApi(page, [
    { status: 409, body: { statusCode: 409, error: 'Conflict', code: 'flag_in_use', message: 'in use', dependentFlags: [{ id: 'B', key: 'child-one' }, { id: 'C', key: 'child-two' }], runningExperiments: [{ id: 'E', name: 'Checkout test' }] } },
    { status: 409, body: { statusCode: 409, message: 'The flag was modified concurrently' } },
    { status: 204 },
  ], calls);
  await page.goto('/flags/A');
  await expect(page.getByLabel('Key')).toHaveValue('parent-flag');
  await confirmDelete(page);
  const alert = page.getByRole('alert').filter({ hasText: 'still in use' });
  await expect(alert).toContainText('parent-flag was not deleted');
  await expect(alert).toContainText('Flags that depend on it: child-one, child-two.');
  await expect(alert).toContainText('Running experiments: Checkout test.');
  await expect(page).toHaveURL(/\/flags\/A(\?|$)/);
  expect(calls).toEqual(['DELETE']);
  // Another conflict keeps the generic message and no stale "in use" text
  await confirmDelete(page);
  await expect(page.getByText('Something went wrong')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'still in use' })).toHaveCount(0);
  // Once nothing uses it, the delete goes through and leaves the editor
  await confirmDelete(page);
  await expect(page).toHaveURL(/\/flags(\?|$)/);
  expect(calls).toHaveLength(3);
});

test('only running experiments: no empty list of flags is shown', async ({ page }) => {
  await mockApi(page, [{ status: 409, body: { code: 'flag_in_use', dependentFlags: [], runningExperiments: [{ id: 'E', name: 'Pricing' }] } }], []);
  await page.goto('/flags/A');
  await confirmDelete(page);
  const alert = page.getByRole('alert').filter({ hasText: 'still in use' });
  await expect(alert).toContainText('Running experiments: Pricing.');
  await expect(alert).not.toContainText('Flags that depend on it');
});
