import { expect, test, type Page } from '@playwright/test';
import rich from '../src/app/features/sessions/testing/rich-session.json';

/**
 * Session page told as a story (mocked API, events recorded by the real web SDK): header sentence, problems, journey,
 * story rows; the exact reason of a missing video and its action; the public share page without the technical detail.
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
const session = {
  id: 'S1', distinctId: 'cust_1042', environment: 'prod', startedAt: rich.session.startedAt, endedAt: rich.session.endedAt, durationMs: rich.session.durationMs,
  entryUrl: 'http://localhost:4600/', platform: 'web', os: 'macOS', appVersion: '2.4.1', country: 'FR', errorCount: 6, hasReplay: true, bytes: 10,
};
const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: rich.origin, lastTs: rich.session.endedAt, hasFullSnapshot: true };

async function mockApi(page: Page, opts: { chunks?: unknown[]; replay?: unknown; expiresAt?: string } = {}): Promise<void> {
  const detail = { session, events: rich.events, ...(opts.replay ? { replay: opts.replay } : {}) };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/auth/config') return reply(200, {});
    if (path === '/api/v1/share/TOKEN') return reply(200, { kind: 'replay', projectId: 'project-1', expiresAt: opts.expiresAt ?? null, ...detail });
    if (path.endsWith('/sessions/S1')) return reply(200, detail);
    if (path.endsWith('/sessions/S1/replay')) return reply(200, opts.chunks ?? [chunk]);
    if (path.endsWith('/replay/0')) return reply(200, { first_ts: Date.parse(rich.origin), last_ts: Date.parse(rich.session.endedAt), events: [] });
    return reply(200, /\/(comments|session-playlists|cohorts|flags)$/.test(path) ? [] : {});
  });
}

test('rich session: who, one sentence, the problems, the journey and the story', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockApi(page);
  await page.goto('/sessions/S1');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('cust_1042');
  await expect(page.getByText(/1 min 13 s over 5 pages\. Came from the « hiver » campaign \(newsletter\)\. macOS, version 2\.4\.1\./)).toBeVisible();
  const problems = page.getByRole('region', { name: 'Problems during the visit' });
  await expect(problems.getByRole('heading')).toHaveText('3 problems during the visit');
  await expect(problems.getByRole('listitem')).toHaveCount(3);
  await expect(problems.getByText(/6 clicks on .* all with an error/)).toBeVisible();
  const journey = page.getByRole('navigation', { name: 'Pages visited' });
  await expect(journey.getByRole('button')).toHaveCount(5);
  await expect(journey.getByRole('button').first()).toContainText('Home');
  await expect(page.getByText('No activity for 25 s')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Problems 3' })).toBeVisible();
  // the "more" menu holds the rare actions
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('button', { name: 'Delete the session' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Delete the session' })).toBeHidden();
  // the sections do not touch: header sentence, problems, journey, player
  const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
  const order = ['.sub', '.issues', '.journey', 'iframe.player'];
  for (let i = 1; i < order.length; i++) {
    const a = await box(order[i - 1]), b = await box(order[i]);
    expect(b.y - (a.y + a.height), `${order[i - 1]} -> ${order[i]}`).toBeGreaterThanOrEqual(12);
  }
  // a problem seeks the player (no error) and brings it into view; the journey too
  await page.setViewportSize({ width: 1280, height: 560 }); // the player starts below the fold
  await page.evaluate(() => window.scrollTo(0, 0));
  const inView = async () => { const b = await box('iframe.player'); return b.y < 560 && b.y + b.height > 0; };
  expect(await inView()).toBe(false);
  await problems.getByRole('button').first().click();
  await expect.poll(inView).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await journey.getByRole('button').nth(3).click();
  await expect.poll(inView).toBe(true);
  expect(errors).toEqual([]);
});

test('narrow screen (390 px): nothing overflows the page sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto('/sessions/S1');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('cust_1042');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  // the shell clips its content: check the page's own blocks fit in the screen too (only the journey scrolls sideways, inside itself)
  for (const sel of ['st-session-replay', '.issues', '.journey', 'iframe.player', 'aside.side']) {
    const box = await page.locator(sel).first().boundingBox();
    expect(box && box.x + box.width, sel).toBeLessThanOrEqual(391);
  }
});

test('no video: the exact reason and the page that fixes it; the story stays usable', async ({ page }) => {
  await mockApi(page, { chunks: [], replay: { status: 'not_recorded', reason: 'no_banner', possible: [] } });
  await page.goto('/sessions/S1');
  await expect(page.getByText('No video recording for this visit')).toBeVisible();
  await expect(page.getByText('Recording waits for the visitor\'s consent, and no consent banner is published.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Publish a consent banner' })).toHaveAttribute('href', '/settings/consent');
  await expect(page.locator('iframe.player')).toHaveCount(0);
  const row = page.locator('ol.story > li.row button').nth(2);
  await expect(row).toBeEnabled();
  await row.click();
  await expect(row).toHaveClass(/now/);
});

test('share page: journey and problems in plain words; no technical detail, internal cause, notes or settings links', async ({ page }) => {
  await mockApi(page, { chunks: [], replay: { status: 'not_recorded', reason: 'quota', possible: [] }, expiresAt: '2026-12-22T10:00:00.000Z' });
  await page.goto('/share/TOKEN');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('cust_1042');
  await expect(page.getByText(/^Expires .*2026/)).toBeVisible();
  const problems = page.getByRole('region', { name: 'Problems during the visit' });
  await expect(problems.getByRole('listitem')).toHaveCount(3);
  await expect(problems.getByText(/request failed/i)).toHaveCount(2); // the failed requests, told without method or URL
  await expect(page.getByText('No video recording for this visit')).toBeVisible();
  await expect(page.locator('st-session-replay').getByRole('link')).toHaveCount(0);
  await expect(page.getByText(/technical detail/i)).toHaveCount(0);
  await expect(page.getByRole('radio', { name: /^Notes/ })).toHaveCount(0);
  const text = (await page.locator('st-session-replay').innerText()).replace(/\s+/g, ' ');
  expect(text).not.toMatch(/quota|sampl|turned off|TypeError|Cannot read|\/api\/|POST|localhost|checkout_clicked|add_to_cart/i);
});
