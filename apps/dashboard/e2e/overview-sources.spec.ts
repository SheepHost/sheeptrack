import { expect, test, type Page } from '@playwright/test';

/** Overview: sources and campaigns carry an icon next to their (unchanged) label, and the UTM card exists and switches dimension. */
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
const r = (value: string, visitors: number, pageviews: number) => ({ value, visitors, pageviews });
const web = (campaigns: ReturnType<typeof r>[]) => ({
  pageviews: 100, visitors: 60, sessions: 70, avgSessionSeconds: 30, bounceRate: 0.2, series: [],
  pages: [r('/', 50, 80)], entryPages: [],
  sources: [r('reddit.com', 20, 30), r('l.facebook.com', 10, 12), r('newsletter', 8, 9), r('(direct)', 7, 8), r('notreddit.com', 3, 3)],
  campaigns, mediums: [r('email', 9, 12), r('cpc', 4, 5)], terms: [], contents: [], countries: [], browsers: [], systems: [], platforms: [],
});

async function mockApi(page: Page, campaigns: ReturnType<typeof r>[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (/\/(funnels|retention|paths|events|sessions|flags|experiments|cohorts|dashboards|events\/names|events\/properties|properties)$/.test(path)) body = [];
    else if (path.endsWith('/analytics/web')) body = web(campaigns);
    else if (path.endsWith('/analytics/trends')) {
      body = { interval: 'day', buckets: ['2026-11-24T00:00:00'], series: [{ id: 'A', label: 'A', data: [60], total: 60 }, { id: 'B', label: 'B', data: [100], total: 100 }, { id: 'C', label: 'C', data: [1], total: 1 }] };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

const card = (page: Page, title: RegExp) => page.locator('section.card', { has: page.locator('h3', { hasText: title }) });

test('sources and campaigns show an icon chip, look-alike hosts stay generic', async ({ page }) => {
  await mockApi(page, [r('launch', 15, 20), r('automne', 6, 7)]);
  await page.goto('/overview');
  const sources = card(page, /Sources principales|Top sources/);
  await expect(sources.locator('st-source-icon')).toHaveCount(5);
  await expect(sources.locator('st-source-icon .txt').first()).toHaveText('reddit.com');
  await expect(sources.locator('st-source-icon .glyph svg')).toHaveCount(5);
  const campaigns = card(page, /Campagnes \(UTM\)|Campaigns \(UTM\)/);
  await expect(campaigns.locator('st-source-icon .txt')).toHaveText(['launch', 'automne']);
  // each chip gets its own tint; the look-alike is neutral grey, not reddit orange
  const tones = await sources.locator('st-source-icon .glyph').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--tone')));
  expect(tones[0]).toBe('#ff4500');
  expect(tones[4]).toBe('var(--text-2)'); // neutral grey token
  await page.screenshot({ path: 'test-results/overview-sources.png', fullPage: true });
});

test('campaigns card shows the empty state without campaign data, sources unaffected', async ({ page }) => {
  await mockApi(page, []);
  await page.goto('/overview');
  await expect(card(page, /Sources principales|Top sources/).locator('st-source-icon')).toHaveCount(5);
  await expect(card(page, /Campagnes \(UTM\)|Campaigns \(UTM\)/).locator('st-source-icon')).toHaveCount(0);
  await expect(card(page, /Campagnes \(UTM\)|Campaigns \(UTM\)/)).toBeVisible();
});

test('UTM card switches to mediums: plain labels, no source icon', async ({ page }) => {
  await mockApi(page, [r('launch', 15, 20)]);
  await page.goto('/overview');
  const utm = card(page, /Campagnes \(UTM\)|Campaigns \(UTM\)/);
  await expect(utm.locator('st-source-icon .txt')).toHaveText(['launch']);
  await utm.getByRole('radio', { name: /^Medium$/ }).click();
  await expect(utm.locator('st-source-icon')).toHaveCount(0);
  await expect(utm.locator('.val')).toHaveText(['email', 'cpc']);
});
