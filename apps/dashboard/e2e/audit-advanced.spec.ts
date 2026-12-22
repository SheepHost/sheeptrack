import { expect, test, type Page, type Route } from '@playwright/test';

/** Organization > Audit against a fake API: the real routes are covered by ee/server/src/e2e/audit-advanced.e2e.ts. */
const me = {
  user: { id: 'user-1', email: 'owner@sheeptrack.local', name: 'Owner' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1', tenancyMode: 'single',
};
const entry = (i: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, actor: 'user:user-1', action: i % 2 ? 'member.role' : 'project.update', target: `target-${i}`, metadata: {}, ts: new Date(Date.UTC(2026, 11, 8, 10, 0, 0) - i * 60_000).toISOString(), ...over,
});

interface Fake {
  module: boolean; modulesStatus: number; searchStatus: number; searchDelay: number; retentionDays: number;
  searches: URLSearchParams[]; exports: string[];
  /** Capabilities a custom role takes away from the user (an admin then, not the owner). */
  removed: string[];
}
const fresh = (): Fake => ({ module: true, modulesStatus: 200, searchStatus: 200, searchDelay: 0, retentionDays: 1825, searches: [], exports: [], removed: [] });

async function mockApi(page: Page, s: Fake) {
  const errs: string[] = [];
  const orgs = s.removed.length ? [{ ...me.organizations[0], role: 'admin', restriction: { name: 'Limited admin', removed: s.removed } }] : me.organizations;
  page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/v1/**', async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, { ...me, organizations: orgs });
    if (path === '/api/v1/organizations') return reply(200, orgs);
    if (path === '/api/v1/projects') return reply(200, []);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/organizations/org-1/members') return reply(200, [{ userId: 'user-1', email: 'owner@sheeptrack.local', name: 'Owner', role: 'owner', createdAt: '2026-01-01T00:00:00Z' }]);
    if (path === '/api/v1/organizations/org-1/billing') return reply(200, { enabled: false, status: 'none', plan: null, hasCustomer: false, cancelAtPeriodEnd: false, currentPeriodEnd: null, plans: [], modules: [] });
    if (path === '/api/v1/organizations/org-1/modules') return s.modulesStatus === 200 ? reply(200, { modules: { audit_log_advanced: s.module }, info: {}, license: null }) : reply(s.modulesStatus, { message: 'boom' });
    if (path === '/api/v1/organizations/org-1/audit') return reply(200, [entry(1), entry(2)]);
    if (path === '/api/v1/organizations/org-1/audit/retention') return reply(200, { days: s.retentionDays, baseDays: 365 });
    if (path === '/api/v1/organizations/org-1/audit/search') {
      s.searches.push(url.searchParams);
      if (s.searchDelay) await new Promise((r) => setTimeout(r, s.searchDelay));
      if (s.searchStatus !== 200) return reply(s.searchStatus, { message: 'nope' });
      const cursor = url.searchParams.get('cursor');
      if (url.searchParams.get('action') === 'none.*') return reply(200, { items: [], nextCursor: null });
      return cursor ? reply(200, { items: [entry(4), entry(5)], nextCursor: null }) : reply(200, { items: [entry(1), entry(2), entry(3)], nextCursor: 'next-page' });
    }
    if (path === '/api/v1/organizations/org-1/audit/export') {
      s.exports.push(url.search);
      return route.fulfill({ status: 200, contentType: 'text/csv', headers: { 'content-disposition': 'attachment; filename="audit-log-2026-12-08.csv"' }, body: 'id,ts\r\n' });
    }
    return reply(200, []);
  });
  return errs;
}

const openAudit = async (page: Page) => { await page.goto('/organization'); await expect(page.getByRole('heading', { name: 'Members', level: 2 })).toBeVisible(); await page.getByRole('radio', { name: 'Audit log' }).click(); };

test('with the module: filters, older pages, retention and both exports', async ({ page }) => {
  const s = fresh();
  const errs = await mockApi(page, s);
  await openAudit(page);
  await expect(page.locator('[data-test="audit-filters"]')).toBeVisible();
  await expect(page.locator('[data-test="audit-locked"]')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
  await expect(page.locator('[data-test="audit-retention"]')).toHaveText('Entries are kept for 1825 days.');

  // Older entries by cursor: the second request carries the cursor of the first answer, rows are appended once.
  await page.locator('[data-test="audit-older"]').click();
  await expect(page.getByRole('cell', { name: 'target-5' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'target-1', exact: true })).toHaveCount(1);
  await expect(page.locator('[data-test="audit-older"]')).toHaveCount(0);
  expect(s.searches.at(-1)?.get('cursor')).toBe('next-page');

  // Filters travel as typed (trimmed), the last day picked is included, the older button restarts from the first page.
  await page.getByLabel('Actor (exact)').fill(' user:user-1 ');
  await page.getByLabel('Action (member.* for a prefix)').fill('member.*');
  await page.getByLabel('Target contains').fill('bill');
  await page.getByLabel('From').fill('2026-12-01');
  await page.getByLabel('To (included)').fill('2026-12-02');
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect.poll(() => s.searches.length).toBe(3);
  const p = s.searches.at(-1)!;
  expect([p.get('actor'), p.get('action'), p.get('q'), p.get('cursor')]).toEqual(['user:user-1', 'member.*', 'bill', null]);
  expect(p.get('from')).toBe(new Date(2026, 11, 1).toISOString());
  expect(p.get('to')).toBe(new Date(2026, 11, 3).toISOString());

  // The export links carry the applied filters; clicking downloads the streamed file.
  const csvHref = await page.locator('[data-test="export-csv"]').getAttribute('href');
  expect(csvHref).toContain('/audit/export?');
  expect(csvHref).toContain('format=csv');
  expect(csvHref).toContain('actor=user%3Auser-1');
  expect(await page.locator('[data-test="export-ndjson"]').getAttribute('href')).toContain('format=ndjson');
  // The click starts a browser download (the link has the download attribute), which Playwright cannot route: the same URL is fetched instead.
  // The file name header is checked by the server e2e.
  await expect(page.locator('[data-test="export-csv"]')).toHaveAttribute('download', '');
  const status = await page.evaluate(async (u) => (await fetch(u!)).status, csvHref);
  expect(status).toBe(200);
  expect(s.exports.at(-1)).toContain('action=member.*');

  // Typing without pressing Search changes nothing: the links still describe the list on screen.
  await page.getByLabel('Target contains').fill('other');
  expect(await page.locator('[data-test="export-csv"]').getAttribute('href')).toContain('q=bill');

  // Empty result, then reset.
  await page.getByLabel('Action (member.* for a prefix)').fill('none.*');
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('No entry')).toBeVisible();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
  expect(await page.locator('[data-test="export-csv"]').getAttribute('href')).not.toContain('actor=');
  expect(errs).toEqual([]);
});

test('reversed dates are refused on the page, without a request', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await openAudit(page);
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
  const before = s.searches.length;
  await page.getByLabel('From').fill('2026-12-05');
  await page.getByLabel('To (included)').fill('2026-12-01');
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toHaveText('The start date must be before the end date.');
  expect(s.searches.length).toBe(before);
  // The same day on both sides is a valid one-day range.
  await page.getByLabel('To (included)').fill('2026-12-05');
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toHaveCount(0);
  await expect.poll(() => s.searches.length).toBe(before + 1);
});

test('retention forever and a server that fails or lacks the edition: readable messages, the page stays usable', async ({ page }) => {
  const s = fresh();
  s.retentionDays = 0;
  await mockApi(page, s);
  await openAudit(page);
  await expect(page.locator('[data-test="audit-retention"]')).toHaveText('Entries are kept without a time limit.');
  s.searchStatus = 404;
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toContainText('commercial edition not installed');
  s.searchStatus = 400;
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toHaveText('These filters are not valid.');
  s.searchStatus = 500;
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toHaveText('The audit log could not be loaded. Try again.');
  s.searchStatus = 200;
  await page.locator('[data-test="audit-filters"]').getByRole('button', { name: 'Search' }).click();
  await expect(page.locator('[data-test="audit-error"]')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
});

test('without the module: the base log is shown with an upgrade card, no filters and no export; module check failing does not hide the base log', async ({ page }) => {
  const s = fresh();
  s.module = false;
  await mockApi(page, s);
  await openAudit(page);
  await expect(page.locator('[data-test="audit-locked"]')).toBeVisible();
  await expect(page.locator('[data-test="audit-locked"]')).toContainText('Advanced audit log');
  await expect(page.locator('[data-test="audit-filters"]')).toHaveCount(0);
  await expect(page.locator('[data-test="export-csv"]')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
  expect(s.searches.length).toBe(0);

  const s2 = fresh();
  s2.modulesStatus = 500;
  const page2 = await page.context().newPage();
  await mockApi(page2, s2);
  await openAudit(page2);
  await expect(page2.getByRole('cell', { name: 'target-1' })).toBeVisible();
  await expect(page2.locator('[data-test="audit-filters"]')).toHaveCount(0);
});

test('a custom role without the right to export: no export links, and the S3 tab says why instead of failing', async ({ page }) => {
  const s = fresh(); s.removed = ['export_data'];
  await mockApi(page, s);
  await openAudit(page);
  await expect(page.getByRole('cell', { name: 'target-1' })).toBeVisible();
  await expect(page.locator('[data-test="export-csv"]')).toHaveCount(0);
  await expect(page.locator('[data-test="export-ndjson"]')).toHaveCount(0);
  await page.getByRole('radio', { name: 'S3 export' }).click();
  await expect(page.getByText(/Limited admin.*export data/)).toBeVisible();
  await expect(page.locator('st-organization-s3-export')).toHaveCount(0);
});
