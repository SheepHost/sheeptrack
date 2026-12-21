import { expect, test, type Page } from '@playwright/test';

/**
 * Refresh / Retry must start from the current time (a "last hour" range used to be re-sent with the bounds of the first load),
 * and a custom range must read the same days, those of the project's time zone, everywhere: the inputs, the requests, the title of the period.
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
const web = { pageviews: 10, visitors: 5, sessions: 6, avgSessionSeconds: 30, bounceRate: 0.2, series: [], pages: [], entryPages: [], sources: [], campaigns: [], countries: [], browsers: [], systems: [], platforms: [] };
interface Seen { filters: { dateFrom?: string; dateTo?: string; lastDays?: number }; interval: string }

async function mockApi(page: Page, opts: { failFirst?: boolean; timezone?: string } = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  let failures = opts.failFirst ? 2 : 0; // the page asks for the current and the previous period
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [{ ...project, timezone: opts.timezone ?? project.timezone }];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (/\/(funnels|retention|paths|events|sessions|flags|experiments|cohorts|dashboards|events\/names|events\/properties|properties)$/.test(path)) body = [];
    else if (path.endsWith('/analytics/web')) {
      const b = JSON.parse(route.request().postData() ?? '{}') as Seen;
      if (failures > 0) { failures--; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }); }
      seen.push(b);
      body = web;
    } else if (path.endsWith('/analytics/trends')) {
      body = { interval: 'hour', buckets: ['2026-11-24T00:00:00'], series: [{ id: 'A', label: 'A', data: [5], total: 5 }, { id: 'B', label: 'B', data: [10], total: 10 }, { id: 'C', label: 'C', data: [1], total: 1 }] };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return seen;
}
// the page asks for the current period first, then the previous one
const current = (seen: Seen[], i: number) => seen.filter((_, k) => k % 2 === 0)[i];

test('Refresh on the last hour asks for the hour that ends now, not the hour of the first load', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto('/overview?range=1h');
  await expect(page.locator('st-stat').first()).toBeVisible();
  await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2);
  const first = current(seen, 0).filters;
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: /refresh|actualiser|rafra/i }).click();
  await expect.poll(() => seen.length).toBeGreaterThanOrEqual(4);
  const second = current(seen, 1).filters;
  expect(new Date(second.dateTo!).getTime() - new Date(first.dateTo!).getTime(), 'dateTo moved forward').toBeGreaterThanOrEqual(1400);
  expect(new Date(second.dateFrom!).getTime() - new Date(first.dateFrom!).getTime(), 'dateFrom moved forward').toBeGreaterThanOrEqual(1400);
  expect(new Date(second.dateTo!).getTime() - new Date(second.dateFrom!).getTime()).toBe(3600_000);
});

test('Retry after an error also starts from the current time', async ({ page }) => {
  const seen = await mockApi(page, { failFirst: true });
  await page.goto('/overview?range=1h');
  const retry = page.getByRole('button', { name: /retry|réessayer/i });
  await expect(retry).toBeVisible();
  const before = Date.now();
  await page.waitForTimeout(1200);
  await retry.click();
  await expect(page.locator('st-stat').first()).toBeVisible();
  await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2);
  expect(new Date(current(seen, 0).filters.dateTo!).getTime()).toBeGreaterThanOrEqual(before + 1000);
});

test.describe('a project in Paris read from Tokyo', () => {
  test.use({ timezoneId: 'Asia/Tokyo', locale: 'en-GB' });

  test('a range with only an end shows the 7 days that end there, and the requests ask for the same days of the project', async ({ page }) => {
    const seen = await mockApi(page, { timezone: 'Europe/Paris' });
    await page.goto('/overview?range=custom&to=2026-10-25');
    await expect(page.locator('st-stat').first()).toBeVisible();
    const inputs = page.locator('st-date-range input[type=date]');
    await expect(inputs.nth(0)).toHaveValue('2026-10-19');
    await expect(inputs.nth(1)).toHaveValue('2026-10-25');
    const f = current(seen, 0).filters;
    // days of Paris: the end is the next midnight there (the autumn change makes the last day 25 h long)
    expect(f.dateFrom).toBe('2026-10-18T22:00:00.000Z');
    expect(f.dateTo).toBe('2026-10-25T23:00:00.000Z');
    await expect(page.locator('.sub')).toContainText(/October 19 .*October 25/);
  });

  test('the last 7 days start at midnight in Paris, 6 days back, and are compared with the 7 before up to the same time', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-20T23:30:00Z') }); // 00:30 on the 21st in Paris
    const seen = await mockApi(page, { timezone: 'Europe/Paris' });
    await page.goto('/overview');
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.slice(0, 2).map((b) => [b.filters.dateFrom, b.filters.dateTo!.slice(0, 15)])).toEqual([['2026-12-14T23:00:00.000Z', '2026-12-20T23:3'], ['2026-12-07T23:00:00.000Z', '2026-12-13T23:3']]);
  });

  test('a link with a period over 400 days shows the latest 400 and says so', async ({ page }) => {
    const seen = await mockApi(page, { timezone: 'Europe/Paris' });
    await page.goto('/overview?range=custom&from=2025-01-01&to=2026-12-21');
    await expect(page.locator('[data-test=period-shortened]')).toContainText('400 days');
    await expect(page.locator('st-date-range input[type=date]').nth(0)).toHaveValue('2025-11-17');
    await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2);
    expect(current(seen, 0).filters).toMatchObject({ dateFrom: '2025-11-16T23:00:00.000Z', dateTo: '2026-12-21T23:00:00.000Z' });
    // picking a preset takes the note away
    await page.locator('st-date-range select').selectOption('30d');
    await expect(page.locator('[data-test=period-shortened]')).toHaveCount(0);
    // a date picked too far away moves the other one, and the note comes back
    await page.locator('st-date-range select').selectOption('custom');
    await page.locator('st-date-range input[type=date]').nth(0).fill('2024-01-01');
    await page.locator('st-date-range input[type=date]').nth(0).blur();
    await expect(page.locator('st-date-range input[type=date]').nth(1)).toHaveValue('2025-02-03');
    await expect(page.locator('[data-test=period-shortened]')).toBeVisible();
  });
});

test.describe('custom range, Europe/Paris', () => {
  test.use({ timezoneId: 'Europe/Paris', locale: 'en-GB' });

  test('a custom range without any date falls back to the default period instead of saying "Custom" over 7 days', async ({ page }) => {
    await mockApi(page);
    await page.goto('/overview?range=custom');
    await expect(page.locator('st-stat').first()).toBeVisible();
    await expect(page.locator('st-date-range input[type=date]')).toHaveCount(0);
    await expect(page.locator('st-date-range st-select')).toContainText(/7/);
  });

  test('choosing "Custom" fills the last 7 days, and the data asks for exactly those days', async ({ page }) => {
    const seen = await mockApi(page, { timezone: 'Europe/Paris' });
    await page.goto('/overview');
    await expect(page.locator('st-stat').first()).toBeVisible();
    await page.locator('st-date-range select').selectOption('custom');
    const inputs = page.locator('st-date-range input[type=date]');
    const expected = await page.evaluate(() => {
      const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const to = new Date(), from = new Date(); from.setDate(from.getDate() - 6);
      return { from: day(from), to: day(to), start: new Date(from.getFullYear(), from.getMonth(), from.getDate()).toISOString(), end: new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1).toISOString() };
    });
    await expect(inputs.nth(0)).toHaveValue(expected.from);
    await expect(inputs.nth(1)).toHaveValue(expected.to);
    await expect.poll(() => seen.some((b) => b.filters.dateFrom === expected.start && b.filters.dateTo === expected.end)).toBe(true);
  });
});
