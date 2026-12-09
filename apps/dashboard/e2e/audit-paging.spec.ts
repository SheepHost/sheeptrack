import { expect, test } from '@playwright/test';

/** The audit log pages by the server's X-Next-Cursor, not by the last timestamp: entries sharing a timestamp are not skipped. Mocked API. */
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
const entry = (n: number) => ({ id: `a${n}`, ts: '2026-12-01T10:00:00.123Z', actor: 'system', action: `tie.${n}`, target: null, metadata: {} });

test('audit log: "Load older entries" sends the cursor of the previous page and stops when there is none', async ({ page }) => {
  const asked: (string | null)[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, headers: Record<string, string> = {}) => route.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(body) });
    if (url.pathname === '/api/v1/me') return json(me);
    if (url.pathname === '/api/v1/organizations') return json(me.organizations);
    if (url.pathname === '/api/v1/projects') return json([project]);
    if (url.pathname === '/api/v1/organizations/org-1') return json({ id: 'org-1', name: 'Test organization', plan: null });
    if (url.pathname.endsWith('/audit')) {
      const cursor = url.searchParams.get('cursor');
      asked.push(cursor);
      expect(url.searchParams.has('before')).toBe(false);
      return cursor ? json([entry(3), entry(4)]) : json([entry(1), entry(2)], { 'X-Next-Cursor': 'CURSOR-1' });
    }
    return json([]);
  });
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Audit log' }).or(page.getByRole('tab', { name: 'Audit log' })).or(page.getByRole('button', { name: 'Audit log' })).first().click();
  await expect(page.getByRole('cell', { name: 'tie.2' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'tie.3' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Load older entries' }).click();
  await expect(page.getByRole('cell', { name: 'tie.4' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'tie.1' })).toBeVisible(); // the first page stays
  await expect(page.getByRole('button', { name: 'Load older entries' })).toHaveCount(0); // no cursor on the last page
  expect(asked).toEqual([null, 'CURSOR-1']);
});
