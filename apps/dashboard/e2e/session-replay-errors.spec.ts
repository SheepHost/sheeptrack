import { expect, test, type Page } from '@playwright/test';

/**
 * Replay screen: a failed chunk list is an error to retry (it read as "no replay"), a 404 is the real "no replay",
 * and an unreadable server config no longer silently selects the internal player.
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
const session = { id: 'S1', distinctId: 'user_1', environment: 'prod', startedAt: '2026-11-24T10:00:00.000Z', endedAt: '2026-11-24T10:00:05.000Z', durationMs: 5000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 0, hasReplay: true, bytes: 10 };
const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: session.startedAt, lastTs: session.endedAt };

type Step = 'ok' | 500 | 404;
async function mockApi(page: Page, state: { chunks: Step[]; config: Step[] }): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/auth/config') { const s = state.config.length > 1 ? state.config.shift()! : state.config[0]; return s === 'ok' ? reply(200, {}) : reply(s, { message: 'x' }); }
    if (path.endsWith('/sessions/S1')) return reply(200, { session, events: [] });
    if (path.endsWith('/sessions/S1/replay')) { const s = state.chunks.length > 1 ? state.chunks.shift()! : state.chunks[0]; return s === 'ok' ? reply(200, [chunk]) : reply(s, { message: 'x' }); }
    if (path.endsWith('/replay/0')) return reply(200, []);
    return reply(200, /\/(comments|session-playlists|cohorts|flags)$/.test(path) ? [] : {});
  });
}

test('chunk list: 500 is an error with a retry (not "no replay"), 404 is the real "no replay"', async ({ page }) => {
  await mockApi(page, { chunks: [500, 404], config: ['ok'] });
  await page.goto('/sessions/S1');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(page.getByText(/no video recording/i)).toHaveCount(0);
  await alert.getByRole('button').click();
  await expect(page.getByText(/no video recording/i).first()).toBeVisible();
  // an older server says nothing about the cause: the generic possible causes are listed
  await expect(page.getByText('Possible reasons for a missing recording')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('server config unreadable: an error with a retry, then the player once it can be read', async ({ page }) => {
  await mockApi(page, { chunks: ['ok'], config: [500, 'ok'] });
  await page.goto('/sessions/S1');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(page.locator('iframe.player')).toHaveCount(0);
  await alert.getByRole('button').click();
  await expect(page.locator('iframe.player')).toHaveCount(1);
});
