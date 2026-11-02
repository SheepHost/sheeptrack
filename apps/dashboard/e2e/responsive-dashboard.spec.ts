import { expect, test, type Page } from '@playwright/test';

const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};

const project = {
  id: 'project-1',
  organizationId: 'org-1',
  name: 'Test project',
  publicKey: 'pk_test',
  allowedOrigins: [],
  allowedAppIds: [],
  timezone: 'UTC',
  environmentDefault: 'prod',
  eventSampleRate: 1,
  sessionSampleRate: 1,
  replaySampleRate: 1,
  retentionEventsDays: 30,
  retentionReplayDays: 7,
  replayQuotaMonth: null,
  settings: {},
};

async function mockDashboardApi(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {};

    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path.endsWith('/analytics/web')) {
      body = {
        pageviews: 10,
        visitors: 8,
        sessions: 6,
        avgSessionSeconds: 30,
        bounceRate: 0.2,
        series: [],
        pages: [],
        entryPages: [],
        sources: [],
        campaigns: [],
        countries: [],
        browsers: [],
        systems: [],
        platforms: [],
      };
    } else if (path.endsWith('/analytics/trends')) {
      body = {
        interval: 'day',
        buckets: [],
        series: [
          { id: 'A', label: 'Visitors', data: [], total: 8 },
          { id: 'B', label: 'Pageviews', data: [], total: 10 },
          { id: 'C', label: 'Errors', data: [], total: 0 },
        ],
        previous: { buckets: [], series: [] },
      };
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

async function openOverview(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await mockDashboardApi(page);
  await page.goto('/overview');
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.locator('st-toolbar')).toBeVisible();
}

test('does not overflow horizontally and positions the mobile navigation drawer within the viewport', async ({
  page,
}) => {
  await openOverview(page, 390);

  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewport);

  await page.locator('button.menu').click();
  const sidebar = page.locator('st-sidebar');
  await expect(sidebar).toHaveClass(/open/);
  await expect.poll(async () => (await sidebar.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  const box = await sidebar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
});

test('keeps toolbar selectors from overlapping at tablet width', async ({ page }) => {
  await openOverview(page, 800);

  const controls = await page.locator('st-toolbar .start > st-select').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }),
  );
  expect(controls.length).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < controls.length; i += 1) {
    expect(controls[i].left).toBeGreaterThanOrEqual(controls[i - 1].right);
    expect(controls[i].top).toBeLessThan(controls[i - 1].bottom);
  }
});
