import { expect, test, type Page } from '@playwright/test';

/** Replay list on a phone: stacked rows instead of the squeezed table, no sideways scroll, a row opens the session; the table comes back when wider. */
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
const ts = new Date(Date.now() - 3_600_000).toISOString();
const session = (i: number, over: Record<string, unknown> = {}) => ({
  id: `s${i}`, distinctId: `user_${i}`, environment: 'prod', startedAt: ts, endedAt: ts, durationMs: 151_000, entryUrl: 'https://shop.test/cart',
  platform: 'web', os: 'Windows', appVersion: null, country: 'BE', errorCount: 0, hasReplay: true, bytes: 0, viewed: true, ...over,
});

async function mockApi(page: Page, items: unknown[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = [];
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path.endsWith('/sessions')) body = { items, nextCursor: null };
    else if (/\/sessions\/s\d+$/.test(path)) body = { session: items[0], events: [], truncated: false, totalEvents: 0, omitted: null };
    else if (path.endsWith('/events')) body = { events: [], nextCursor: null };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('phone: each session is a two-line row with its marker and play button, the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, [session(1, { errorCount: 2, viewed: false }), session(2, { frustrationScore: 80, rageClicks: 4 }), session(3, { hasReplay: false, country: null })]);
  await page.goto('/sessions');
  const rows = page.locator('.m-list > li');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('st-table table')).toHaveCount(0); // no hidden duplicate of the rows
  await expect(rows.nth(0).locator('.m-user')).toHaveText('user_1');
  await expect(rows.nth(0).locator('.m-meta')).toContainText('2:31');
  await expect(rows.nth(0).locator('.m-meta')).toContainText('web / Windows');
  await expect(rows.nth(0)).toContainText('2 errors');
  await expect(rows.nth(0).locator('.unseen')).toHaveCount(1);
  await expect(rows.nth(1)).toContainText('Frustrated');
  await expect(rows.nth(2).locator('.play.off')).toHaveCount(1); // no replay: no play button
  // nothing runs off the right edge: no sideways scroll, every row fits the viewport
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const b of await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))) expect(b).toBeLessThanOrEqual(390);
  // the user name and the time share the first line
  const [user, time] = await Promise.all([rows.nth(0).locator('.m-user').boundingBox(), rows.nth(0).locator('.m-time').boundingBox()]);
  expect(Math.abs(user!.y + user!.height - (time!.y + time!.height))).toBeLessThan(4);
  await rows.nth(0).locator('button.m-row').click();
  await expect(page).toHaveURL(/\/sessions\/s1/);
});

test('phone: no sessions keeps the empty state; wider than 1100px shows the table', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, []);
  await page.goto('/sessions');
  await expect(page.locator('st-empty-state')).toBeVisible();
  await expect(page.locator('.m-list')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, [session(1)]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await expect(page.locator('st-table table')).toBeVisible();
  await expect(page.locator('.m-list')).toHaveCount(0);
  // back to phone width without a reload: the list takes over
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.m-list > li')).toHaveCount(1);
  await expect(page.locator('st-table table')).toHaveCount(0);
});
