import { expect, test, type Page } from '@playwright/test';

/**
 * The next pages of events / issues / sessions must ask for the window of the first page: with a new "now" per page the
 * window slid under the cursor. A failed "Load more" must retry itself, and not throw away the pages already shown.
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
const ts = '2026-11-24T10:00:00.000Z';
const ev = (i: number) => ({ id: `e${i}`, ts, name: `event_${i}`, distinctId: `u${i}`, personId: `p${i}`, sessionId: null, environment: 'prod', props: {} });
const issue = (i: number) => ({ id: `i${i}`, fingerprint: `f${i}`, title: `Issue ${i}`, status: 'open', firstSeen: ts, lastSeen: ts, count: 3, lastVersion: '1.0', versions: ['1.0'], resolvedVersion: null });
const session = (i: number) => ({ id: `s${i}`, distinctId: `user_${i}`, environment: 'prod', startedAt: ts, endedAt: ts, durationMs: 5000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 0, hasReplay: false, bytes: 0 });

interface Call { from: string; to: string; cursor: string | null }
async function mockApi(page: Page, failMoreOnce: { value: boolean }): Promise<Record<'events' | 'issues' | 'sessions', Call[]>> {
  const calls = { events: [] as Call[], issues: [] as Call[], sessions: [] as Call[] };
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url()), path = url.pathname, q = url.searchParams;
    let body: unknown = {};
    const record = (kind: keyof typeof calls, from: string, to: string) => calls[kind].push({ from, to, cursor: q.get('cursor') });
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path.endsWith('/events')) {
      record('events', q.get('dateFrom') ?? q.get('from') ?? '', q.get('dateTo') ?? q.get('to') ?? '');
      if (q.get('cursor') === 'c1' && failMoreOnce.value) { failMoreOnce.value = false; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }); }
      body = q.get('cursor') ? { events: [ev(3), ev(4)], nextCursor: null } : { events: [ev(1), ev(2)], nextCursor: 'c1' };
    } else if (path.endsWith('/issues')) {
      record('issues', q.get('from') ?? '', q.get('to') ?? '');
      body = q.get('cursor') ? { items: [issue(3)], nextCursor: null } : { items: [issue(1), issue(2)], nextCursor: 'c1' };
    } else if (path.endsWith('/sessions')) {
      record('sessions', q.get('dateFrom') ?? q.get('from') ?? '', q.get('dateTo') ?? q.get('to') ?? '');
      body = q.get('cursor') ? { items: [session(3)], nextCursor: null } : { items: [session(1), session(2)], nextCursor: 'c1' };
    } else if (/\/(funnels|retention|paths|flags|experiments|cohorts|dashboards|events\/names|events\/properties|properties|session-playlists)$/.test(path)) body = [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return calls;
}

test('events: "Load more" asks for the window of the first page, and a failed one retries without dropping the rows', async ({ page }) => {
  const fail = { value: true };
  const calls = await mockApi(page, fail);
  await page.goto('/events');
  await expect(page.getByText('event_2')).toBeVisible();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /load more|plus/i }).click();
  // the first "Load more" fails: rows stay, an error with Retry shows
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('event_1')).toBeVisible();
  await expect(page.getByText('event_2')).toBeVisible();
  await page.waitForTimeout(300);
  await page.getByRole('alert').getByRole('button').click();
  await expect(page.getByText('event_4')).toBeVisible();
  // the retry added the next page to the ones already there, it did not restart from page one
  for (const n of ['event_1', 'event_2', 'event_3', 'event_4']) await expect(page.getByText(n)).toBeVisible();
  expect(calls.events.map((c) => c.cursor)).toEqual([null, 'c1', 'c1']);
  const [first, ...rest] = calls.events;
  for (const c of rest) expect([c.from, c.to]).toEqual([first.from, first.to]);
});

test('issues: "Load more" asks for the window of the first page', async ({ page }) => {
  const calls = await mockApi(page, { value: false });
  await page.goto('/errors');
  await expect(page.getByText('Issue 2')).toBeVisible();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /load more|plus/i }).click();
  await expect(page.getByText('Issue 3')).toBeVisible();
  expect(calls.issues).toHaveLength(2);
  expect([calls.issues[1].from, calls.issues[1].to]).toEqual([calls.issues[0].from, calls.issues[0].to]);
});

test('sessions: the next page asks for the window of the first page', async ({ page }) => {
  const calls = await mockApi(page, { value: false });
  await page.goto('/sessions');
  await expect(page.getByText('user_2')).toBeVisible();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /^next$|suivant/i }).click();
  await expect(page.getByText('user_3')).toBeVisible();
  await page.getByRole('button', { name: /previous|précédent/i }).click();
  await expect(page.getByText('user_1')).toBeVisible();
  expect(calls.sessions.map((c) => c.cursor)).toEqual([null, 'c1', null]);
  for (const c of calls.sessions) expect([c.from, c.to]).toEqual([calls.sessions[0].from, calls.sessions[0].to]);
});
