import { expect, test, type Page } from '@playwright/test';

/** Replays: a visit happening now, against a fake API (the player itself is not served here: see packages/player for what it does with the messages). */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const iso = (ago: number) => new Date(Date.now() - ago).toISOString();
const base = { distinctId: 'user_1', environment: 'prod', durationMs: 20_000, entryUrl: 'https://shop.test/', platform: 'web', os: null, appVersion: null, country: 'FR', errorCount: 0, hasReplay: true, bytes: 10, viewed: true };

interface Fake { live: boolean; owned: boolean; replay: Record<string, unknown>; polls: number; listed: URLSearchParams[]; patches: { settings?: { replay?: { live?: boolean } } }[] }
const fresh = (o: Partial<Fake> = {}): Fake => ({ live: true, owned: true, replay: {}, polls: 0, listed: [], patches: [], ...o });

async function mockApi(page: Page, s: Fake): Promise<void> {
  const started = iso(20_000);
  const session = () => ({ ...base, id: 'S1', startedAt: started, endedAt: iso(1000), live: s.live });
  const project = () => ({
    id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
    environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: { replay: s.replay },
  });
  const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: started, lastTs: started, hasFullSnapshot: true };
  const view = (id: string, path: string) => ({ id, ts: iso(5000), name: '$pageview', distinctId: 'user_1', props: { url: 'https://shop.test' + path } });
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(me);
    if (path === '/api/v1/organizations') return reply(me.organizations);
    if (path === '/api/v1/organizations/org-1/modules') return reply({ modules: { live_replay: s.owned }, info: {}, license: null });
    if (path === '/api/v1/projects') return reply([project()]);
    if (path === '/api/v1/projects/project-1') { if (req.method() === 'PATCH') { const b = req.postDataJSON(); s.patches.push(b); s.replay = b.settings.replay; } return reply(project()); }
    if (path.endsWith('/sessions')) { s.listed.push(url.searchParams); return reply({ items: url.searchParams.get('live') && !s.live ? [] : [session()], nextCursor: null }); }
    if (path.endsWith('/sessions/S1')) return reply({ session: session(), events: [view('a', '/')], truncated: false, totalEvents: 1, omitted: null });
    if (path.endsWith('/sessions/S1/live')) {
      if (!s.owned) return reply({ error: 'module_required', module: 'live_replay' }, 402);
      s.polls++;
      return reply({ enabled: true, live: s.live, asOf: iso(0), silentMs: 1000, session: session(), chunks: [], events: s.polls > 1 ? [view('b', '/cart')] : [], overflow: false });
    }
    if (path.endsWith('/sessions/S1/replay')) return reply([chunk]);
    if (path.endsWith('/events')) return reply({ events: [], nextCursor: null });
    return reply(/\/(comments|session-playlists|cohorts|flags|\d+)$/.test(path) ? [] : {});
  });
}

test('list: the badge, and a "Live" filter without a period', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/sessions');
  await expect(page.locator('st-badge', { hasText: 'Live' })).toHaveCount(1);
  const chip = page.locator('.chips').getByRole('button', { name: 'Live', exact: true });
  await chip.click();
  await expect(page).toHaveURL(/live=true/);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.chips').getByRole('button', { name: /^Filters/ })).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => s.listed.at(-1)?.get('live')).toBe('true');
  expect(s.listed.at(-1)?.has('from')).toBe(false);
  await chip.click();
  await expect(page).not.toHaveURL(/live=/);
});

test('session: the story grows by itself, and the page becomes a replay when the visit ends', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/sessions/S1');
  await expect(page.getByText('/cart').first()).toBeVisible({ timeout: 15_000 });
  const url = page.url();
  s.live = false;
  await expect(page.getByText(/Visit over|visit is over|ended/i).first()).toBeVisible({ timeout: 10_000 });
  expect(page.url()).toBe(url);
});

test('without the module: the badge stays, the live view is not asked for', async ({ page }) => {
  const s = fresh({ owned: false });
  await mockApi(page, s);
  await page.goto('/sessions/S1');
  await expect(page.locator('iframe.player')).toHaveCount(1);
  await page.waitForTimeout(3000);
  expect(s.polls).toBe(0);
});

test('settings: switched off, the project keeps its other replay settings and the filter goes away', async ({ page }) => {
  const s = fresh({ replay: { canvas: true } });
  await mockApi(page, s);
  await page.goto('/settings/project?project=project-1');
  await page.getByRole('switch', { name: 'Live view' }).click();
  await page.getByRole('button', { name: /^Save( changes)?$/ }).first().click();
  await expect.poll(() => s.patches.length).toBe(1);
  expect(s.patches[0].settings?.replay).toMatchObject({ live: false, canvas: true });
  s.live = false;
  await page.goto('/sessions');
  await expect(page.locator('.chips').getByRole('button', { name: 'Not viewed' })).toBeVisible();
  await expect(page.locator('.chips').getByRole('button', { name: 'Live', exact: true })).toHaveCount(0);
});
