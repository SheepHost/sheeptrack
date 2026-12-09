import { expect, test, type Page } from '@playwright/test';

/** Error detail with a linked GitHub repo: the suspect commit shows (login only), a pause shows a hint, no result or no repo shows nothing. */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {}, githubRepo: 'acme/shop', githubHtmlUrl: 'https://github.example.test/acme/shop', githubSourceRoot: '', githubTagPrefix: 'v',
};
const issue = {
  id: 'issue-1', fingerprint: 'fp', title: 'TypeError: boom', status: 'open', firstSeen: '2026-11-24T10:00:00.000Z', lastSeen: '2026-11-24T10:00:00.000Z', count: 3,
  lastVersion: '1.0.0', versions: ['1.0.0'], resolvedVersion: null, githubIssueNumber: null, githubIssueUrl: null, githubState: null, githubClaimedAt: null,
};
const detail = {
  issue, sessions: [],
  occurrences: [{ id: 'o1', ts: '2026-11-24T10:00:00.000Z', distinctId: 'u1', sessionId: null, release: '1.0.0', message: 'boom', stack: 'TypeError: boom\n    at f (src/a.ts:10:3)', stackResolved: null, url: null }],
};
const commit = {
  commit: { sha: 'a'.repeat(40), authorLogin: 'alice', message: 'fix: handle empty cart', committedAt: '2026-11-20T10:00:00.000Z', url: `https://github.example.test/acme/shop/commit/${'a'.repeat(40)}` },
  reason: null, frame: { path: 'src/a.ts', line: 10, ref: 'v1.0.0' },
};

type Suspect = { status: number; body: unknown };
async function mockApi(page: Page, suspect: Suspect, linked = true, calls: string[] = []): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [linked ? project : { ...project, githubRepo: null, githubHtmlUrl: null }]);
    if (path.endsWith('/issues/issue-1/suspect-commit')) { calls.push(path); return reply(suspect.status, suspect.body); }
    if (path.endsWith('/issues/issue-1')) return reply(200, detail);
    return reply(200, /\/(comments|session-playlists|cohorts|flags)$/.test(path) ? [] : {});
  });
}

test('suspect commit: message, short sha, login and date, linking to the commit on GitHub; no e-mail', async ({ page }) => {
  await mockApi(page, { status: 200, body: commit });
  await page.goto('/errors/issue-1');
  const section = page.getByRole('region', { name: 'Suspect commit' });
  await expect(section).toBeVisible();
  const link = section.getByRole('link', { name: 'fix: handle empty cart' });
  await expect(link).toHaveAttribute('href', commit.commit!.url);
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(section).toContainText('aaaaaaa');
  await expect(section).toContainText('by alice');
  await expect(section).toContainText('src/a.ts:10 at v1.0.0');
  await expect(section).not.toContainText('@');
});

test('suspect commit: GitHub access paused shows a hint; nothing found, a server error or no linked repo show nothing', async ({ page }) => {
  await mockApi(page, { status: 200, body: { commit: null, reason: 'paused', frame: null, pausedUntil: '2026-11-24T11:00:00.000Z' } });
  await page.goto('/errors/issue-1');
  await expect(page.getByText('GitHub access is paused')).toBeVisible();
  await expect(page.getByRole('link', { name: /fix:/ })).toHaveCount(0);

  for (const s of [{ status: 200, body: { commit: null, reason: 'not_found', frame: null } }, { status: 500, body: { message: 'x' } }]) {
    await page.unroute('**/api/v1/**');
    await mockApi(page, s);
    await page.goto('/errors/issue-1');
    await expect(page.getByRole('heading', { name: 'TypeError: boom' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Suspect commit' })).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0); // no error banner for a missing extra
  }

  await page.unroute('**/api/v1/**');
  const calls: string[] = [];
  await mockApi(page, { status: 200, body: commit }, false, calls);
  await page.goto('/errors/issue-1');
  await expect(page.getByRole('heading', { name: 'TypeError: boom' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Suspect commit' })).toHaveCount(0);
  expect(calls, 'a project without a repo never asks').toHaveLength(0);
});
