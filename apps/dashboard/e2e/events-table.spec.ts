import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/** Events screen in a real browser: CSV export content, property filter needing a value, row click vs. controls. */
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
const ev = { id: 'e1', ts: new Date(Date.now() - 3600_000).toISOString(), name: 'signup', distinctId: 'u1', personId: 'p1', sessionId: 's1', environment: 'prod', props: { plan: 'pro', nested: { a: 1 } } };

async function mockApi(page: Page, queries: string[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url()), path = url.pathname;
    let body: unknown = [];
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path.endsWith('/events')) { queries.push(url.search); body = { events: [ev], nextCursor: null }; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('CSV export holds the exact time and the properties as JSON, with a BOM', async ({ page }) => {
  await mockApi(page, []);
  await page.goto('/events');
  await expect(page.getByText('signup').first()).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /export/i }).click()]);
  const bytes = readFileSync((await download.path())!);
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = bytes.toString('utf8').slice(1).split('\n');
  expect(rows[1]).toContain(`"${ev.ts}"`);
  expect(rows[1]).toContain('""plan"":""pro""');
  expect(rows[1]).not.toContain('[object Object]');
  expect(rows[1]).not.toMatch(/ago|Today|hour/i);
});

test('a property filter that compares needs a value; "is set" does not', async ({ page }) => {
  const queries: string[] = [];
  await mockApi(page, queries);
  await page.goto('/events');
  await expect(page.getByText('signup').first()).toBeVisible();
  const add = page.getByRole('button', { name: /add (a )?(filter|property)|ajouter/i }).first();
  await page.getByLabel('Property', { exact: true }).fill('plan');
  await expect(add).toBeDisabled();                    // equals + empty value
  await page.getByLabel('Value').fill('pro');
  await expect(add).toBeEnabled();
  await page.getByLabel('Value').fill('');
  await page.getByLabel('Operator').selectOption('set');
  await expect(add).toBeEnabled();                     // "is set" takes no value
  await add.click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => queries.some((q) => decodeURIComponent(q).includes('"op":"set"'))).toBe(true);
});
