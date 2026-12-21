import { expect, test, type Page } from '@playwright/test';

const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {},
};
const points = [[60, 40, 120], [250, 120, 300], [420, 60, 40], [250, 300, 90], [380, 440, 70]].map(([x, y, count]) => ({ x, y, count }));
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** Stands in for the sandboxed player: answers `ready`, then reports the recorded document size once it is told to load. */
const playerStub = (width: number, height: number) => `<!doctype html><script>
  addEventListener('message', (e) => { if (e.data && e.data.type === 'load') parent.postMessage({ type: 'pageSize', width: ${width}, height: ${height} }, '*'); });
  parent.postMessage({ type: 'ready', version: 1 }, '*');
</script>`;

/** Requests the page made, to check which device it asked for. */
const asked: { path: string; device: string | null }[] = [];

async function open(page: Page, recorded: { width: number; height: number }, snapshotFor: string[] = ['desktop', 'mobile'], url = '/heatmaps?project=project-1&p=/', ready = '.sheet.on-page', playerOrigin: string | null = 'http://player.test'): Promise<void> {
  asked.length = 0;
  await page.route('**/player/index.html', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: playerStub(recorded.width, recorded.height) }));
  await page.route('**/api/v1/**', async (route) => {
    const u = new URL(route.request().url()), path = u.pathname, device = u.searchParams.get('device');
    if (path.includes('/heatmaps/')) asked.push({ path: path.split('/heatmaps/')[1], device });
    // a page can only be drawn by a player on another origin (its page is stubbed above)
    if (path === '/api/v1/auth/config') return route.fulfill(json({ signupAllowed: false, oidcEnabled: false, tenancyMode: 'single', playerOrigin }));
    if (path === '/api/v1/me') return route.fulfill(json(me));
    if (path === '/api/v1/organizations') return route.fulfill(json(me.organizations));
    if (path === '/api/v1/projects') return route.fulfill(json([project]));
    if (path.endsWith('/heatmaps/pages')) return route.fulfill(json([{ urlPattern: '/', clicks: 520, pageViewsWithScroll: 90 }]));
    if (path.endsWith('/heatmaps/clicks')) return route.fulfill(json({ urlPattern: '/', device, grid: 500, total: device === 'mobile' ? 32 : 520, devices: { desktop: 520, mobile: 32 }, points }));
    if (path.endsWith('/heatmaps/snapshot')) return device && !snapshotFor.includes(device) ? route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }) : route.fulfill(json({ sessionId: 's1', seq: 0, showSeq: 0, showAt: '2026-11-18T08:00:01.000Z', url: '/', href: 'https://shop.example/', pageViewAt: '2026-11-18T08:00:00.000Z' }));
    if (path.endsWith('/replay')) return route.fulfill(json([{ seq: 0, kind: 'dom', firstTs: '2026-11-18T08:00:00.000Z', lastTs: '2026-11-18T08:00:05.000Z' }]));
    if (path.endsWith('/replay/0')) return route.fulfill(json({ events: [] }));
    return route.fulfill(json({}));
  });
  await page.goto(url);
  await expect(page.locator(ready)).toBeVisible({ timeout: 20_000 }); // the first load of a cold dev server compiles on demand
}

const geometry = (page: Page) => page.evaluate(() => {
  const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
  const stage = r('.stage'), sheet = r('.sheet'), canvas = r('st-heat-canvas');
  return { stageL: stage.left, stageR: stage.right, sheetL: sheet.left, sheetR: sheet.right, sheetW: sheet.width, sheetH: sheet.height, canvasW: canvas.width, canvasH: canvas.height };
});

test('a page recorded on a phone stays phone-sized and centred in a desktop frame, the click overlay on top of it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, { width: 390, height: 844 });
  const g = await geometry(page);
  expect(g.sheetW).toBeCloseTo(390, 0); // not blown up to the ~1100 px stage
  expect(g.sheetH).toBeCloseTo(844, 0);
  expect(g.sheetL - g.stageL).toBeCloseTo(g.stageR - g.sheetR, 0); // centred (the stage may carry a scrollbar: sub-pixel slack only)
  expect(g.canvasW).toBeCloseTo(g.sheetW, 0);
  expect(g.canvasH).toBeCloseTo(g.sheetH, 0);
  await page.screenshot({ path: process.env['SHOT'] ?? 'test-results/heatmap-phone-page.png' });
});

test('a desktop recording wider than the frame is still scaled down to the frame width', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, { width: 1440, height: 3000 });
  const g = await geometry(page);
  expect(g.sheetW).toBeLessThan(1440);
  expect(g.sheetW).toBeGreaterThan(700);
  expect(g.sheetR).toBeLessThanOrEqual(g.stageR + 1);
});

test('the device control asks the server for one layout at a time, shows the clicks per device, and keeps the choice in the link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, { width: 1440, height: 3000 });
  const control = page.getByRole('radiogroup', { name: /Device|Appareil/ });
  await expect(control.getByRole('radio', { name: /Desktop|Ordinateur/ })).toContainText('520');
  await expect(control.getByRole('radio', { name: /Mobile/ })).toContainText('32');
  expect([...new Set(asked.filter((a) => a.path !== 'pages').map((a) => `${a.path}:${a.device}`))].sort()).toEqual(['clicks:desktop', 'snapshot:desktop']);
  asked.length = 0;
  await control.getByRole('radio', { name: /Mobile/ }).click();
  await expect(page).toHaveURL(/device=mobile/);
  // (a URL change also re-runs the queries once more: only the device they ask for matters here)
  const layouts = () => [...new Set(asked.filter((a) => a.path !== 'pages').map((a) => `${a.path}:${a.device}`))].sort();
  await expect.poll(layouts).toEqual(['clicks:mobile', 'snapshot:mobile']);
});

test('a mobile heatmap without a replay of a phone is drawn on a phone-wide blank page, not stretched', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, { width: 1440, height: 3000 }, ['desktop'], '/heatmaps?project=project-1&p=/&device=mobile', '.stage.blank .sheet');
  expect((await geometry(page)).sheetW).toBeCloseTo(390, 0);
});

test('without a second domain for the player, the clicks are on a blank page and the reason is given', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, { width: 1440, height: 3000 }, ['desktop'], '/heatmaps?project=project-1&p=/', '.stage.blank .sheet', null);
  await expect(page.getByText('PLAYER_ORIGIN')).toBeVisible();
  await expect(page.locator('st-heat-snapshot')).toHaveCount(0);
  expect(asked.some((a) => a.path === 'snapshot')).toBe(false);
});
