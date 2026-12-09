import { expect, test, type Page } from '@playwright/test';

/** A saved widget whose params this version cannot read must not take the whole dashboard down; notes: local day, one POST per click. */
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
const dashboard = {
  id: 'D', name: 'Main board', updatedAt: '1',
  widgets: [
    { id: 'w1', title: 'No series', type: 'trends', params: {} },
    { id: 'w2', title: 'No steps', type: 'funnel', params: { windowSeconds: 60 } },
    { id: 'w3', title: 'Null params', type: 'retention', params: null },
    { id: 'w4', title: 'From the future', type: 'hologram', params: { a: 1 } },
  ],
};

async function mockApi(page: Page, posted: { body: Record<string, unknown> }[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = [];
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/dashboards/D') body = dashboard;
    else if (path === '/api/v1/projects/project-1/annotations' && req.method() === 'POST') { await new Promise((r) => setTimeout(r, 500)); posted.push({ body: JSON.parse(req.postData() ?? '{}') }); body = { id: 'n1', ts: '2026-11-24T00:00:00Z', text: 'x' }; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('a dashboard with unreadable widget params still renders all its widgets, with working links', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockApi(page, []);
  await page.goto('/dashboards/D');
  await expect(page.getByRole('heading', { name: 'No series' })).toBeVisible();
  for (const title of ['No steps', 'Null params', 'From the future']) await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const links = page.locator('section.widget a', { hasText: /open/i });
  await expect(links).toHaveCount(4);
  expect(errors).toEqual([]);
});

test.describe('notes', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });
  test('the date starts on the local day, and a double click on Save posts one note', async ({ page }) => {
    const posted: { body: Record<string, unknown> }[] = [];
    await mockApi(page, posted);
    await page.goto('/dashboards/D');
    await page.getByRole('button', { name: /annotations/i }).click();
    const local = await page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    await expect(page.locator('input[type=date]')).toHaveValue(local);
    const save = page.getByRole('button', { name: 'Save' });
    await expect(save).toBeDisabled(); // empty text
    await page.locator('.notes input.f').nth(1).fill('Launch');
    await save.dblclick();
    await page.waitForTimeout(900);
    expect(posted).toHaveLength(1);
    expect(posted[0].body['text']).toBe('Launch');
    expect(posted[0].body['ts']).toBe(`${local}T00:00:00.000Z`); // the project zone here is UTC
  });
});
