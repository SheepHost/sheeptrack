import { expect, test, type Page } from '@playwright/test';

/** Shell robustness: skip link, launch screen, late answers after a project switch, malformed links and drafts. */
const me = { user: { id: 'u1', email: 'test@sheeptrack.local', name: 'Test User' }, organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }], currentOrganizationId: 'org-1', tenancyMode: 'single' };
const proj = (id: string, name: string) => ({ id, organizationId: 'org-1', name, publicKey: 'pk_' + id, allowedOrigins: [], allowedAppIds: [], timezone: 'UTC', environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {} });
const projects = [proj('project-1', 'Project A'), proj('project-2', 'Project B')];
const mcp = (host: string) => ({ mcpEnabled: true, mcpTools: [], mcpWrite: false, url: 'https://' + host + '/mcp', catalog: [{ name: 'list_events', write: false }] });

async function mockApi(page: Page, extra?: (path: string, reply: (b: unknown) => Promise<void>) => Promise<boolean> | boolean): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (b: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
    if (extra && (await extra(path, reply))) return;
    if (path === '/api/v1/me') return reply(me);
    if (path === '/api/v1/organizations') return reply(me.organizations);
    if (path === '/api/v1/projects') return reply(projects);
    if (path.includes('/analytics/')) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }); // results are not under test: the page must show an error, not crash
    return reply([]);
  });
}

/** Client-side navigation without a reload: the router listens to popstate. */
const go = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')); }, url);

test('skip link: Tab reaches it first, Enter moves focus to the content and does not reload the app', async ({ page }) => {
  let documents = 0;
  page.on('request', (r) => { if (r.resourceType() === 'document') documents++; });
  await mockApi(page);
  await page.goto('/events?range=30d');
  await expect(page.locator('main')).toBeVisible();
  const loaded = documents;
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  expect(documents).toBe(loaded);
  expect(page.url()).toContain('/events');
  expect(page.url()).toContain('range=30d');
});

test('launch screen: a slow first call that fails ends on the retry screen, with no console error', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/v1/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/v1/me') { await new Promise((r) => setTimeout(r, 1500)); return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/overview');
  await expect(page.locator('st-launch-screen')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Server unreachable' })).toBeVisible();
  await expect(page.locator('st-launch-screen')).toHaveCount(0);
  expect(errors.filter((e) => !/503|Failed to load resource/.test(e))).toEqual([]);
});

test('late answer for the previous project is dropped after a project switch', async ({ page }) => {
  await mockApi(page, async (path, reply) => {
    if (path === '/api/v1/projects/project-1/mcp') { await new Promise((r) => setTimeout(r, 1500)); await reply(mcp('a.example')); return true; }
    if (path === '/api/v1/projects/project-2/mcp') { await reply(mcp('b.example')); return true; }
    return false;
  });
  await page.goto('/settings/mcp?org=org-1&project=project-1');
  await expect(page.locator('main')).toBeVisible();
  await go(page, '/settings/mcp?org=org-1&project=project-2');
  await expect(page.locator('main')).toContainText('b.example');
  await page.waitForTimeout(2000); // project A's answer lands now
  await expect(page.locator('main')).toContainText('b.example');
  await expect(page.locator('main')).not.toContainText('a.example');
});

const broken: [string, string, string][] = [
  ['/funnels', 'q', JSON.stringify({ steps: [{ event: 5 }, null], order: 'zz', windowUnit: 'zz' })],
  ['/funnels', 'q', JSON.stringify({ steps: [{ event: 'a', properties: [5, { key: 'k', op: 'zz' }] }, { event: 'b' }] })],
  ['/trends', 'q', JSON.stringify({ series: [null, { event: 5, math: 'zz', property: 5, properties: 'x' }], interval: 'zz', chart: 'zz' })],
  ['/trends', 'q', '{not json'],
  ['/retention', 'q', JSON.stringify({ period: 'zz', startProperties: 'x' })],
  ['/paths', 'tab', 'zzz'],
  ['/heatmaps', 'tab', 'zzz'],
];
for (const [path, key, value] of broken) {
  test('malformed link ' + path + '?' + key + '=' + value.slice(0, 40) + ' falls back to the defaults', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await mockApi(page);
    await page.goto(path + '?' + key + '=' + encodeURIComponent(value));
    await expect(page.locator('main h1')).toBeVisible();
    await page.waitForTimeout(800);
    expect(errors).toEqual([]);
    await expect(page.locator('main')).not.toContainText(/tabHint\./);
    // the bad value is replaced in the URL once the page has settled
    await expect.poll(() => new URL(page.url()).searchParams.get(key)).not.toBe(value);
  });
}

test('malformed saved draft in localStorage is ignored and cleaned up', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await mockApi(page);
  await page.addInitScript(() => {
    localStorage.setItem('st.draft.funnels.project-1', JSON.stringify({ steps: [{ event: 5 }, null] }));
    localStorage.setItem('st.draft.insights.project-1', '{oops');
  });
  await page.goto('/funnels?org=org-1&project=project-1');
  await expect(page.locator('main h1')).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.getByText('Step 1', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
  await page.goto('/trends?org=org-1&project=project-1');
  await expect(page.locator('main h1')).toBeVisible();
  await page.waitForTimeout(600);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('st.draft.insights.project-1'))).toBeNull();
});

for (const [role, alerts, create] of [['viewer', 0, 0], ['member', 1, 0], ['admin', 1, 1]] as const) {
  test(`menus offer a ${role} only what the role may open`, async ({ page }) => {
    const orgs = [{ ...me.organizations[0], role }];
    await mockApi(page, async (path, reply) => {
      if (path === '/api/v1/me') { await reply({ ...me, organizations: orgs }); return true; }
      if (path === '/api/v1/organizations') { await reply(orgs); return true; }
      return false;
    });
    await page.goto('/overview');
    await expect(page.locator('st-sidebar').getByRole('link', { name: 'Dashboards' })).toBeVisible();
    await expect(page.locator('st-sidebar').getByRole('link', { name: 'Alerts' })).toHaveCount(alerts);
    await expect(page.locator('st-select.proj option', { hasText: 'New project' })).toHaveCount(create);
    // an entry that is an action does not stay selected as if it were the project
    await page.locator('st-select.proj select').selectOption('__manage');
    await expect(page).toHaveURL(/\/projects/);
    await expect(page.locator('st-select.proj select')).toHaveValue('project-1');
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('option', { name: /^Dashboards/ })).toBeVisible();
    await expect(page.getByRole('option', { name: /^Alerts/ })).toHaveCount(alerts);
  });
}
