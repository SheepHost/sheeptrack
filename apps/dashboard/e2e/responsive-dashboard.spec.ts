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
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/organizations/org-1/members') body = [{ userId: 'user-1', email: 'a.rather.long.address@example-company.com', name: 'Test User', role: 'owner', createdAt: '2026-01-01T00:00:00Z' }];
    else if (path === '/api/v1/organizations/org-1/invitations') body = [];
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

test('keeps toolbar controls (project, period, filters) from overlapping at tablet width', async ({ page }) => {
  await openOverview(page, 800);

  const controls = await page.locator('st-toolbar .start > :is(st-select, st-date-range, button)').evaluateAll((elements) =>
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

test('narrow pages never get clipped: no element of the view extends past a 375 px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockDashboardApi(page);
  await page.goto('/organization');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('st-table').first()).toBeVisible();
  // The shell clips horizontal overflow, so scrollWidth stays clean: measure the boxes instead.
  const clipped = await page.evaluate(() => [...document.querySelectorAll('main *')]
    .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !el.closest('.scroll'))
    .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`).slice(0, 5));
  expect(clipped).toEqual([]);
});

test('first run: welcome form turns typed addresses into origins and lands on the install steps', async ({ page }) => {
  let projects: unknown[] = [];
  let created: { allowedOrigins?: string[] } | undefined;
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects' && req.method() === 'POST') {
      created = req.postDataJSON();
      projects = [{ ...project, id: 'project-new', name: 'Shop', allowedOrigins: created!.allowedOrigins }];
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(projects[0]) });
    } else if (path === '/api/v1/projects') body = projects;
    else if (path.endsWith('/snippet')) body = { publicKey: 'pk_test', host: 'http://127.0.0.1:4300' };
    else if (path.endsWith('/events')) body = [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/projects');
  const welcome = page.locator('.welcome');
  await expect(welcome.getByRole('heading', { level: 1 })).toBeVisible();
  await welcome.getByRole('textbox', { name: /^(Nom|Name)/ }).fill('Shop');
  await welcome.getByRole('textbox', { name: /production/ }).fill('Shop.Example.com/pricing?x=1');
  await welcome.getByRole('textbox', { name: /(développement|Development)/ }).fill('localhost:5173');
  await welcome.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/settings\/install\?.*project=project-new/);
  expect(created?.allowedOrigins).toEqual(['https://shop.example.com', 'http://localhost:5173']);
  await expect(page.locator('.chips code')).toHaveText(['https://shop.example.com', 'http://localhost:5173']);
});

test('filters popover: closes with Escape, an outside click or its button, even after a filter change', async ({ page }) => {
  await openOverview(page, 1280);
  const pop = page.locator('#st-filters');
  const more = page.locator('button.more');
  await more.click();
  await pop.locator('select').selectOption('prod');
  await expect(page).toHaveURL(/env=prod/);
  await expect(pop).toBeVisible(); // a filter change keeps the panel open
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await more.click();
  await pop.locator('input').fill('1.2.0');
  await pop.locator('input').press('Enter');
  await expect(page).toHaveURL(/version=1\.2\.0/);
  await page.mouse.click(600, 600);
  await expect(pop).toBeHidden();
  await more.click();
  await expect(pop).toBeVisible();
  await more.click();
  await expect(pop).toBeHidden();
});
