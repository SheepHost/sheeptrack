import { expect, test, type Page } from '@playwright/test';

/** Live feed: a stream the server refuses (401) is shown as a failure, not as a pause chosen by the user. */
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
const event = { id: 'e1', ts: '2026-11-24T10:00:00.000Z', name: 'signup', distinctId: 'u1', personId: 'p1', sessionId: null, environment: 'prod', props: {} };

async function mockApi(page: Page, state: { live: 'refused' | 'ok'; sessionValid: boolean; meCalls: number }): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') { state.meCalls++; return state.sessionValid || state.meCalls === 1 ? reply(200, me) : reply(401, { message: 'Unauthorized' }); }
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path.endsWith('/live')) {
      if (state.live === 'refused') return route.fulfill({ status: 401, contentType: 'application/json', body: '{"message":"Unauthorized"}' });
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `event: event\ndata: ${JSON.stringify(event)}\n\n` });
    }
    return reply(200, []);
  });
}

test('stream refused with the session still valid: "Disconnected" with a way to resume, not "Paused"', async ({ page }) => {
  const state = { live: 'refused' as 'refused' | 'ok', sessionValid: true, meCalls: 0 };
  await mockApi(page, state);
  await page.goto('/events/live');
  await expect(page.getByRole('status').getByText('Disconnected')).toBeVisible();
  await expect(page.getByRole('status').getByText('Paused')).toHaveCount(0);
  await expect.poll(() => state.meCalls).toBeGreaterThanOrEqual(2); // the session was probed
  state.live = 'ok';
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByText('signup').first()).toBeVisible();
  await expect(page.getByRole('status').getByText('Disconnected')).toHaveCount(0); // (the canned stream ends, so the browser then reconnects: live / reconnecting)
});

test('stream refused because the session expired: the user is taken to the login form', async ({ page }) => {
  const state = { live: 'refused' as 'refused' | 'ok', sessionValid: false, meCalls: 0 };
  await mockApi(page, state);
  await page.goto('/events/live');
  await expect(page).toHaveURL(/\/login/);
});

test('the live feed offers the environment only: no period and no version, which it does not follow', async ({ page }) => {
  await mockApi(page, { live: 'ok', sessionValid: true, meCalls: 0 });
  await page.goto('/events/live?version=9.9.9&range=30d');
  await expect(page.getByText('signup').first()).toBeVisible();
  await expect(page.locator('st-date-range')).toHaveCount(0);
  await page.getByRole('button', { name: 'Filters', exact: true }).click(); // no count: the version of the link is not applied here
  await expect(page.locator('#st-filters').getByLabel('Environment')).toBeVisible();
  await expect(page.locator('#st-filters').getByText('Version')).toHaveCount(0);
  await page.goto('/events');
  await expect(page.locator('st-date-range')).toBeVisible();
});

test('/events: a failed load shows the error, never "nothing received, install the SDK"', async ({ page }) => {
  await mockApi(page, { live: 'ok', sessionValid: true, meCalls: 0 });
  await page.route('**/api/v1/projects/*/events?*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }));
  await page.goto('/events');
  await expect(page.locator('st-load-error')).toBeVisible();
  await expect(page.locator('st-empty-state')).toHaveCount(0);
});
