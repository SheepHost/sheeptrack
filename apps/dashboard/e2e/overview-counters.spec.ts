import { expect, test, type Page } from '@playwright/test';

/**
 * Regression: the overview counters froze on a random frame of their count-up after a reload (e.g. "9" instead of "108").
 * The tiles are projected under a skeleton that stays up at least 300 ms once shown, so they were created, and began their
 * animation, before being attached to the page; the animation stopped at its first frame. The API answers slowly here, so the
 * skeleton does show.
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
const web = (visitors: number, sessions: number, pageviews: number) => ({
  pageviews, visitors, sessions, avgSessionSeconds: 30, bounceRate: 0.2, series: [],
  pages: [], entryPages: [], sources: [], campaigns: [], countries: [], browsers: [], systems: [], platforms: [],
});

async function mockApi(page: Page, delayMs: number): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (/\/(funnels|retention|paths|events|sessions|flags|experiments|cohorts|dashboards|events\/names|events\/properties|properties)$/.test(path)) body = [];
    else if (path.endsWith('/analytics/web')) {
      await new Promise((r) => setTimeout(r, delayMs));
      // the previous period starts more than 8 days back (the default range is 7 days)
      const dateFrom = JSON.parse(route.request().postData() ?? '{}').filters?.dateFrom as string | undefined;
      const isPrevious = !!dateFrom && new Date(dateFrom).getTime() < Date.now() - 8 * 86_400_000;
      body = isPrevious ? web(180, 200, 400) : web(108, 120, 228);
    } else if (path.endsWith('/analytics/trends')) {
      await new Promise((r) => setTimeout(r, delayMs));
      body = {
        interval: 'day', buckets: ['2026-11-24T00:00:00'],
        series: [{ id: 'A', label: 'A', data: [108], total: 108 }, { id: 'B', label: 'B', data: [228], total: 228 }, { id: 'C', label: 'C', data: [12], total: 12 }],
        previous: { buckets: ['2026-11-17T00:00:00'], series: [{ id: 'A', label: 'A', data: [180], total: 180 }, { id: 'B', label: 'B', data: [400], total: 400 }, { id: 'C', label: 'C', data: [5], total: 5 }] },
      };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

const tiles = (page: Page) => page.locator('st-stat .value').allTextContents().then((v) => v.map((t) => t.trim()));

for (const delayMs of [0, 400, 900]) {
  test(`overview counters end on the real numbers after every reload (API answering in ${delayMs} ms)`, async ({ page }) => {
    await mockApi(page, delayMs);
    await page.goto('/overview');
    for (let i = 0; i < 4; i++) {
      await expect(page.locator('st-stat').first()).toBeVisible();
      // well past the 400 ms count-up and the 300 ms minimum skeleton time
      await page.waitForTimeout(1500);
      expect(await tiles(page), `load #${i + 1}`).toEqual(['108', '120', '228', '12']);
      await page.reload();
    }
  });
}
