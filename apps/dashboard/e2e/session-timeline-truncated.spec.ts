import { expect, test } from '@playwright/test';

/** A very long session: the server leaves out the middle events; the timeline must say so instead of looking complete. */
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
const session = { id: 'S1', distinctId: 'user_1', environment: 'prod', startedAt: '2026-11-24T10:00:00.000Z', endedAt: '2026-11-24T11:00:00.000Z', durationMs: 3600_000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 0, hasReplay: false, bytes: 0 };
const ev = (i: number, iso: string) => ({ id: 'e' + i, ts: iso, name: 'purchase_' + i, distinctId: 'user_1', props: {} });

for (const truncated of [true, false]) {
  test('timeline of a ' + (truncated ? 'cut' : 'complete') + ' session', async ({ page }) => {
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      const reply = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (path === '/api/v1/me') return reply(me);
      if (path === '/api/v1/organizations') return reply(me.organizations);
      if (path === '/api/v1/projects') return reply([project]);
      if (path.endsWith('/sessions/S1')) {
        const events = [ev(1, '2026-11-24T10:00:10.000Z'), ev(2, '2026-11-24T10:59:50.000Z')];
        return reply(truncated
          ? { session, events, truncated: true, totalEvents: 5002, omitted: { count: 5000, afterIndex: 0, from: '2026-11-24T10:00:10.000Z', to: '2026-11-24T10:59:50.000Z' } }
          : { session, events, truncated: false, totalEvents: 2, omitted: null });
      }
      return reply(/\/(replay|comments|session-playlists|cohorts|flags)$/.test(path) ? [] : {});
    });
    await page.goto('/sessions/S1');
    await expect(page.getByText('purchase_1')).toBeVisible();
    const note = page.getByRole('status').filter({ hasText: /Long session/ });
    if (truncated) {
      await expect(note).toBeVisible();
      await expect(note).toContainText('2 of 5002');
      await expect(note).toContainText('5000 events between 0:10 and 59:50');
    } else {
      await expect(note).toHaveCount(0);
    }
  });
}
