import { expect, test, type Page } from '@playwright/test';

/** Overview tiles: the delta against the previous period (text, sign, direction of the colour; errors are inverted; no baseline = no delta). */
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
const web = (visitors: number, sessions: number, pageviews: number) => ({ pageviews, visitors, sessions, avgSessionSeconds: 30, bounceRate: 0.2, series: [], pages: [], entryPages: [], sources: [], campaigns: [], countries: [], browsers: [], systems: [], platforms: [] });

async function mockApi(page: Page, current: ReturnType<typeof web>, previous: ReturnType<typeof web>, errors: [number, number]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(me);
    if (path === '/api/v1/organizations') return reply(me.organizations);
    if (path === '/api/v1/projects') return reply([project]);
    if (path.endsWith('/analytics/web')) {
      const dateFrom = JSON.parse(route.request().postData() ?? '{}').filters?.dateFrom as string;
      return reply(new Date(dateFrom).getTime() < Date.now() - 8 * 86_400_000 ? previous : current); // the previous period starts more than 8 days back
    }
    if (path.endsWith('/analytics/trends')) {
      return reply({ interval: 'day', buckets: ['2026-11-24T00:00:00'], series: [{ id: 'A', label: 'A', data: [1], total: 1 }, { id: 'B', label: 'B', data: [1], total: 1 }, { id: 'C', label: 'C', data: [1], total: errors[0] }],
        previous: { buckets: ['2026-11-17T00:00:00'], series: [{ id: 'A', label: 'A', data: [1], total: 1 }, { id: 'B', label: 'B', data: [1], total: 1 }, { id: 'C', label: 'C', data: [1], total: errors[1] }] } });
    }
    return reply([]);
  });
}
/** [label, value, delta text, class] of each tile. */
const tiles = (page: Page) => page.locator('st-stat').evaluateAll((els) => els.map((e) => ({
  value: e.querySelector('.value')?.textContent?.trim(), delta: e.querySelector('.delta')?.textContent?.replace(/\s+/g, ' ').trim() ?? null, cls: e.querySelector('.delta')?.className ?? '',
})));

test('deltas read "+/-N% vs prev. period", rounded, "no change" at 0, with the colour following the direction (errors: less is good)', async ({ page }) => {
  // visitors 150 vs 100: +50 %; sessions 90 vs 120: -25 %; page views 100 vs 100: 0 %; errors 3 vs 10: -70 % (good)
  await mockApi(page, web(150, 90, 100), web(100, 120, 100), [3, 10]);
  await page.goto('/overview');
  await expect(page.locator('st-stat .delta')).toHaveCount(4);
  await page.waitForTimeout(1200); // the counters finish counting
  const t = await tiles(page);
  expect(t.map((x) => x.value)).toEqual(['150', '90', '100', '3']);
  expect(t.map((x) => x.delta)).toEqual(['+50% vs prev. period', '-25% vs prev. period', 'no change', '-70% vs prev. period']);
  expect(t[0].cls).toContain('up');
  expect(t[1].cls).toContain('down');
  expect(t[2].cls).not.toMatch(/\b(up|down)\b/);
  expect(t[3].cls).toContain('up'); // fewer errors is good news
});

test('no previous period to compare with: no delta at all (not "NaN%", not "Infinity%")', async ({ page }) => {
  await mockApi(page, web(150, 90, 100), web(0, 0, 0), [3, 0]);
  await page.goto('/overview');
  await expect(page.locator('st-stat').first()).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(page.locator('st-stat .delta')).toHaveCount(0);
  expect((await tiles(page)).map((x) => x.value)).toEqual(['150', '90', '100', '3']);
});

test('rounds the change to a whole percent', async ({ page }) => {
  await mockApi(page, web(101, 100, 1000), web(100, 100, 999), [1, 1]); // +1 %, 0 %, +0.1 -> 0 %
  await page.goto('/overview');
  await expect(page.locator('st-stat').first()).toBeVisible();
  await page.waitForTimeout(1200);
  expect((await tiles(page)).map((x) => x.delta)).toEqual(['+1% vs prev. period', 'no change', 'no change', 'no change']);
});
