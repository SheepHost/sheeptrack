import { expect, test, type Page } from '@playwright/test';

/** Regression: a pointer press inside a sheet must reach the fields (the backdrop handler used to return false, so Angular cancelled it and nothing took focus). */
const me = { user: { id: 'u1', email: 'test@sheeptrack.local', name: 'Test User' }, organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }], currentOrganizationId: 'org-1', tenancyMode: 'single' };
const project = { id: 'p1', organizationId: 'org-1', name: 'Alpha', publicKey: 'pk_p1', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC', environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {} };

async function mockApi(page: Page, projects: unknown[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (b: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
    if (path === '/api/v1/me') return reply(me);
    if (path === '/api/v1/organizations') return reply(me.organizations);
    if (path === '/api/v1/projects') return reply(projects);
    return reply([]);
  });
}

async function openSheet(page: Page) {
  await mockApi(page, [project]);
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('a click on a field of the new-project sheet focuses it and typing works', async ({ page }) => {
  const dialog = await openSheet(page);
  for (const [label, text] of [['Name', 'My site'], ['Site address (production)', 'www.example.com'], ['Development address (optional)', 'localhost:5173']] as const) {
    const field = dialog.getByLabel(label);
    await field.click();
    await expect(field).toBeFocused();
    await page.keyboard.type(text);
    await expect(field).toHaveValue(text);
  }
});

test('the sheet still closes on a click on the backdrop, not on a drag that ends there', async ({ page }) => {
  const dialog = await openSheet(page);
  const box = (await dialog.getByLabel('Name').boundingBox())!;
  // Press in a field, release on the backdrop (a text selection that overshoots): stays open.
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(5, 5); await page.mouse.up();
  await expect(dialog).toBeVisible();
  // A real click on the backdrop closes it.
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});
