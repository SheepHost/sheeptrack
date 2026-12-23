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
    else if (/\/(funnels|retention|paths|events|sessions|flags|experiments|cohorts|dashboards|events\/names|events\/properties|properties)$/.test(path)) body = [];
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
  await pop.getByLabel(/^(Environnement|Environment)$/).selectOption('prod');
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

test('groups the analytics views under one entry with tabs, and keeps the entry highlighted on each tab', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockDashboardApi(page);
  await page.goto('/funnels');
  const nav = page.getByRole('navigation', { name: /navigation principale|main navigation/i });
  // One sidebar entry for five views: Trends, Funnels, Retention, Paths, Events are tabs, not entries.
  // /funnels is a sibling tab: the entry is the current section (true), not the current page.
  await expect(nav.getByRole('link', { name: /analyses|analytics/i })).toHaveAttribute('aria-current', 'true');
  await expect(nav.getByRole('link', { name: /^(entonnoirs|funnels)$/i })).toHaveCount(0);
  const tabs = page.locator('st-view-tabs');
  await expect(tabs.getByRole('link')).toHaveCount(5);
  await expect(tabs.locator('a[aria-current="page"]')).toHaveCount(1);
  await tabs.getByRole('link', { name: /rétention|retention/i }).click();
  await expect(page).toHaveURL(/\/retention/);
  await expect(nav.getByRole('link', { name: /analyses|analytics/i })).toHaveAttribute('aria-current', 'true');
  // A view outside the group shows no tabs.
  await page.goto('/overview');
  await expect(page.locator('st-view-tabs')).toHaveCount(0);
});

test('account menu: one avatar button holds account, preferences and sign out, and closes with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockDashboardApi(page);
  await page.goto('/overview');
  const menu = page.locator('#st-account');
  await expect(menu).toBeHidden();
  await page.locator('button.avatar').click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('link')).toHaveCount(1);
  await expect(menu.getByRole('button')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.locator('button.avatar').click();
  await menu.getByRole('button').first().click(); // preferences opens its sheet and the menu is gone
  await expect(menu).toBeHidden();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('phones get a bottom bar whose "More" opens the full drawer', async ({ page }) => {
  await openOverview(page, 390);
  const bar = page.locator('nav.quick');
  await expect(bar).toBeVisible();
  await expect(bar.getByRole('link')).toHaveCount(4);
  await bar.locator('button.menu').click();
  await expect(page.locator('st-sidebar')).toHaveClass(/open/);
  // On /trends the entry is the page itself, not just its section.
  await page.goto('/trends');
  await page.locator('nav.quick button.menu').click();
  await expect(page.locator('st-sidebar').getByRole('link', { name: /analyses|analytics/i })).toHaveAttribute('aria-current', 'page');
});

test('replay filters: dropdowns for closed sets, tri-state chips, free text only under "More criteria"; every choice lands in the URL', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockDashboardApi(page);
  await page.route('**/api/v1/projects/project-1/events/names**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ name: 'checkout_done', count: 4 }]) }));
  await page.route('**/api/v1/projects/project-1/events/property-values**', (r) => {
    const key = new URL(r.request().url()).searchParams.get('key');
    const v = key === 'device_model' ? ['iPhone 15', 'Pixel 8'] : key === 'message' ? ['Network error'] : key === 'selector' ? ['#buy'] : [];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v.map((value) => ({ value, count: 1 }))) });
  });
  await page.goto('/sessions?project=project-1');
  // The page's own button: the header has one too, and the page content only appears once the role is known.
  await page.getByRole('main').getByRole('button', { name: /^(Filtres|Filters)/ }).click();
  const panel = page.locator('#s-filters');
  await expect(panel).toBeVisible();
  // Closed sets are dropdowns; the only text inputs sit behind the disclosure.
  await expect(panel.locator('select')).toHaveCount(7);
  await expect(panel.locator('input[type=text]:visible')).toHaveCount(0);
  await panel.getByLabel(/^(Pays|Country)$/).selectOption('FR');
  await expect(page).toHaveURL(/country=FR/);
  await panel.getByLabel(/^(Durée|Duration)$/).selectOption('30to300');
  await expect(page).toHaveURL(/durMin=30/);
  await expect(page).toHaveURL(/durMax=300/);
  await panel.getByLabel(/^(Durée|Duration)$/).selectOption('');
  await expect(page).not.toHaveURL(/durMin|durMax/);
  // Tri-state chip: off -> with -> without -> off.
  const chip = (n: RegExp) => panel.getByRole('button', { name: n });
  await chip(/avec erreurs|with errors/i).click();
  await expect(page).toHaveURL(/hasError=true/);
  await chip(/avec erreurs|with errors/i).click();
  await expect(page).toHaveURL(/hasError=false/);
  await chip(/sans erreur|without errors/i).click();
  await expect(page).not.toHaveURL(/hasError/);
  // Free text commits on Enter, and survives a later dropdown change.
  await panel.locator('summary').click();
  // Open-ended fields suggest the project's own values (but accept anything typed).
  await expect(panel.locator('datalist option[value="iPhone 15"]')).toHaveCount(1);
  await expect(panel.locator('datalist option[value="Network error"]')).toHaveCount(1);
  await expect(panel.locator('datalist option[value="#buy"]')).toHaveCount(1);
  const user = panel.getByLabel(/^(Utilisateur|User)$/);
  await user.fill('user_42');
  await user.press('Enter');
  await expect(page).toHaveURL(/distinctId=user_42/);
  await panel.getByLabel(/^(Pays|Country)$/).selectOption('DE');
  await expect(page).toHaveURL(/distinctId=user_42/);
  await expect(page).toHaveURL(/country=DE/);
});

test('replay filters: a filter that no dropdown lists (old link, saved filter) stays visible and removable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockDashboardApi(page);
  await page.goto('/sessions?project=project-1&country=FR,DE&durMin=12&browser=Netscape');
  const panel = page.locator('#s-filters');
  await expect(panel).toBeVisible(); // opens by itself while filters apply
  await expect(panel.getByLabel(/^(Pays|Country)$/)).toHaveValue('FR,DE');
  await expect(panel.getByLabel(/^(Navigateur|Browser)$/)).toHaveValue('Netscape');
  await expect(panel.getByLabel(/^(Durée|Duration)$/)).toHaveValue('custom');
  await panel.getByRole('button', { name: /réinitialiser|reset/i }).click();
  await expect(page).not.toHaveURL(/country|durMin|browser/);
});

test('phone drawer is a real modal: focus moves in, the page behind is inert, Escape closes it and gives focus back', async ({ page }) => {
  await openOverview(page, 390);
  const more = page.locator('nav.quick button.menu');
  await more.click();
  const side = page.locator('st-sidebar');
  await expect(side).toHaveClass(/open/);
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('st-sidebar'))).toBe(true);
  await expect(page.locator('.main')).toHaveAttribute('inert', '');
  await expect(page.locator('header.appbar')).toHaveAttribute('inert', '');
  // Focus never leaves the drawer, in either direction, and wraps around: checked after every key press.
  const inDrawer = () => page.evaluate(() => !!document.activeElement?.closest('st-sidebar'));
  const links = await side.locator('a[href]').count();
  for (let i = 0; i < links + 3; i++) { await page.keyboard.press('Tab'); expect(await inDrawer(), `Tab ${i + 1}`).toBe(true); }
  for (let i = 0; i < links + 3; i++) { await page.keyboard.press('Shift+Tab'); expect(await inDrawer(), `Shift+Tab ${i + 1}`).toBe(true); }
  await page.keyboard.press('Escape');
  await expect(side).not.toHaveClass(/open/);
  await expect(page.locator('.main')).not.toHaveAttribute('inert', '');
  await expect(more).toBeFocused();
});

test('the drawer is not modal on desktop: nothing is inert there', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockDashboardApi(page);
  await page.goto('/overview');
  await expect(page.locator('.main')).not.toHaveAttribute('inert', '');
  await expect(page.locator('header.appbar')).not.toHaveAttribute('inert', '');
});
