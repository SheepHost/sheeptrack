import { expect, test, type Page } from '@playwright/test';

/**
 * Going from one flag (experiment) to another while the first answer is still on its way: the late answer must not
 * overwrite the screen, the form must not save the first flag's data on the second one, and nothing chosen for the first
 * experiment (the winner of a stop) may carry over to the second.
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
const flag = (id: string, key: string) => ({
  id, projectId: 'project-1', key, environment: 'dev', version: 1, updatedAt: '2026-11-24T10:00:00Z', updatedBy: null, effectiveActive: false,
  name: `Name of ${key}`, description: '', active: false, filters: [], rolloutPercent: 100, variants: null, payloads: null, serverOnly: false, scheduleOn: null, scheduleOff: null, dependsOn: null,
});
const exp = (id: string, name: string) => ({
  id, projectId: 'project-1', flagId: `f-${id}`, name, goal: { kind: 'event', event: 'signup' }, status: 'running', startedAt: '2026-11-20T10:00:00Z', endedAt: null, createdAt: '2026-11-20T10:00:00Z',
  flag: { id: `f-${id}`, key: `flag_${id}`, environment: 'dev', variants: null },
});
const analysis = (variants: string[]) => ({
  control: variants[0], alpha: 0.05, chiSquare: { chi2: 1, df: 1, pValue: 0.3 }, minSampleSizePerVariant: 100, mde: 0.1, sampleSizeReached: false, significant: false, leader: null,
  variants: variants.map((v) => ({ variant: v, exposed: 50, converted: 5, rate: 0.1, frequentist: null, bayesian: { probBest: 0.5 } })),
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mockApi(page: Page, patches: { url: string; body: Record<string, unknown> }[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/flags') body = [flag('A', 'flag-a'), flag('B', 'flag-b')];
    else if (path === '/api/v1/projects/project-1/flags/A') { await wait(1000); body = flag('A', 'flag-a'); }
    else if (path === '/api/v1/projects/project-1/flags/B') {
      if (req.method() === 'PATCH') { patches.push({ url: path, body: JSON.parse(req.postData() ?? '{}') }); body = flag('B', 'flag-b'); } else body = flag('B', 'flag-b');
    }
    else if (path === '/api/v1/projects/project-1/experiments') body = [exp('A', 'Experiment A'), exp('B', 'Experiment B')];
    else if (path === '/api/v1/projects/project-1/experiments/A/results') { await wait(1000); body = { status: 'running', frozen: false, analysis: analysis(['control', 'only_in_a']) }; }
    else if (path === '/api/v1/projects/project-1/experiments/B/results') body = { status: 'running', frozen: false, analysis: analysis(['control', 'only_in_b']) };
    else if (/\/(cohorts|funnels|retention|paths|events|sessions|dashboards)$/.test(path)) body = [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}
/** Client-side navigation, as a click on a link would do. */
const goTo = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')); }, url);

test('flag editor: the late answer for flag A does not overwrite flag B, and saving patches B with B\'s data', async ({ page }) => {
  const patches: { url: string; body: Record<string, unknown> }[] = [];
  await mockApi(page, patches);
  const askedA = page.waitForRequest((r) => r.url().endsWith('/projects/project-1/flags/A'));
  await page.goto('/flags/A');
  await askedA; // A's answer is now on its way (slow); go to B before it arrives
  await goTo(page, '/flags/B');
  const key = page.getByLabel('Key');
  await expect(key).toHaveValue('flag-b');
  await page.waitForTimeout(1500); // flag A's answer arrives now
  await expect(key).toHaveValue('flag-b');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Name of flag-b');
  await page.getByLabel('Name', { exact: true }).fill('Renamed B');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0].url).toBe('/api/v1/projects/project-1/flags/B');
  expect(patches[0].body['name']).toBe('Renamed B');
  expect(patches[0].body['expectedVersion']).toBe(1); // the version on screen: a change made elsewhere meanwhile is a 409, not overwritten
});

test('experiment: the late results of A do not replace B, and the winner chosen on A is not kept for B', async ({ page }) => {
  await mockApi(page, []);
  await page.goto('/experiments/A');
  await expect(page.getByRole('heading', { name: 'Experiment A' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).first().click();
  await page.getByLabel('Winning variant').selectOption('control');
  await page.keyboard.press('Escape');
  await goTo(page, '/experiments/B');
  await expect(page.getByRole('heading', { name: 'Experiment B' })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByRole('heading', { name: 'Experiment B' })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'only_in_b' })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'only_in_a' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop', exact: true }).first().click();
  await expect(page.getByLabel('Winning variant')).toHaveValue('');
});
