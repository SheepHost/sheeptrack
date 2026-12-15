import { expect, test, type Page } from '@playwright/test';

/** Replay timeline with a very long session: the list stays usable, rows outside the view skip rendering, and reduced motion leaves no endless animation. */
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
const start = Date.parse('2026-11-24T10:00:00.000Z');
const session = { id: 'S1', distinctId: 'user_1', environment: 'prod', startedAt: new Date(start).toISOString(), endedAt: new Date(start + 3_600_000).toISOString(), durationMs: 3_600_000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 0, hasReplay: true, bytes: 10 };
const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: session.startedAt, lastTs: session.endedAt };

async function mockApi(page: Page, count: number): Promise<void> {
  const events = Array.from({ length: count }, (_, i) => ({ id: 'e' + i, name: 'step_' + i, ts: new Date(start + i * 100).toISOString(), distinctId: 'user_1', props: {} }));
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/auth/config') return reply(200, {});
    if (path.endsWith('/sessions/S1')) return reply(200, { session, events });
    if (path.endsWith('/sessions/S1/replay')) return reply(200, [chunk]);
    if (path.endsWith('/replay/0')) return reply(200, []);
    return reply(200, /\/(comments|session-playlists|cohorts|flags)$/.test(path) ? [] : {});
  });
}

for (const count of [0, 1, 5000]) {
  test(`story with ${count} entries`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockApi(page, count);
    const started = Date.now();
    await page.goto('/sessions/S1');
    // One story row per event here (custom events, no page view, nothing folded).
    const rows = page.locator('ol.story > li.row');
    if (count === 0) { await expect(page.getByText('No events')).toBeVisible(); await expect(rows).toHaveCount(0); return; }
    await expect(rows).toHaveCount(count);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(await rows.first().evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('auto');
    // The last row is far outside the view: it is skipped, yet scrolling to it and clicking works.
    const last = rows.last().locator('button');
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeVisible();
    await expect(last).toContainText('step_' + (count - 1));
    await last.click();
    // The technical detail lists the raw events only once opened, with the same row skipping.
    const raw = page.locator('details.tech ol.items').first().locator('> li');
    await expect(raw).toHaveCount(0);
    await page.locator('details.tech > summary').click();
    await expect(raw).toHaveCount(count);
    expect(await raw.first().evaluate((el) => getComputedStyle(el).contentVisibility)).toBe('auto');
    // Reduced motion: nothing animates forever.
    const endless = await page.evaluate(() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.getComputedTiming().iterations === Infinity).length);
    expect(endless).toBe(0);
  });
}
