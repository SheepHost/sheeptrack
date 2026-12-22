import { expect, test } from '@playwright/test';

/** The stop sheet closes once the experiment is stopped, and stays open (winner kept) when the call fails, so it can be retried. */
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
const exp = (id: string, name: string) => ({
  id, projectId: 'project-1', flagId: `f-${id}`, name, goal: { kind: 'event', event: 'signup' }, status: 'running', startedAt: '2026-11-20T10:00:00Z', endedAt: null, createdAt: '2026-11-20T10:00:00Z',
  flag: { id: `f-${id}`, key: `flag_${id}`, environment: 'dev', variants: null },
});
const analysis = (variants: string[]) => ({
  control: variants[0], alpha: 0.05, chiSquare: { chi2: 1, df: 1, pValue: 0.3 }, minSampleSizePerVariant: 100, mde: 0.1, sampleSizeReached: false, significant: false, leader: null,
  variants: variants.map((v) => ({ variant: v, exposed: 50, converted: 5, rate: 0.1, frequentist: null, bayesian: { probBest: 0.5 } })),
});

test('experiment stop: the sheet stays open after a failure, with the winner kept, and closes after a success', async ({ page }) => {
  let stopped = false;
  const stops: unknown[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = {}, status = 200;
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/experiments') body = [{ ...exp('A', 'Experiment A'), status: stopped ? 'stopped' : 'running', endedAt: stopped ? '2026-11-25T10:00:00Z' : null }];
    else if (path === '/api/v1/projects/project-1/experiments/A/results') body = { status: stopped ? 'stopped' : 'running', frozen: stopped, analysis: analysis(['control', 'variant_b']) };
    else if (path === '/api/v1/projects/project-1/experiments/A/stop') {
      stops.push(JSON.parse(req.postData() ?? '{}'));
      if (stops.length === 1) { status = 500; body = { message: 'boom' }; } else { stopped = true; body = { ...exp('A', 'Experiment A'), status: 'stopped' }; }
    }
    else if (/\/(cohorts|funnels|retention|paths|events|sessions|dashboards)$/.test(path)) body = [];
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/experiments/A');
  await expect(page.getByRole('heading', { name: 'Experiment A' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).first().click();
  const winner = page.getByLabel('Winning variant');
  await winner.selectOption('variant_b');
  const confirmStop = async () => {
    await page.getByRole('dialog', { name: 'Stop the experiment' }).getByRole('button', { name: 'Stop', exact: true }).click();
    await page.getByRole('dialog', { name: 'Stop for good?' }).getByRole('button', { name: 'Stop', exact: true }).click();
  };
  await confirmStop();
  await expect(page.getByText('The action failed. Please try again.')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Stop for good?' })).toHaveCount(0);
  await expect(winner).toBeVisible();
  await expect(winner).toHaveValue('variant_b');
  await confirmStop();
  await expect(page.getByText('Experiment stopped', { exact: true })).toBeVisible();
  await expect(winner).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Stop the experiment' })).toHaveCount(0);
  expect(stops).toEqual([{ winner: 'variant_b', ship: true }, { winner: 'variant_b', ship: true }]);
});

test('results that cannot be computed: the experiment stays on screen and can be stopped, the results can be asked for again', async ({ page }) => {
  let stopped = false, resultsOk = false, failedOnceStopped = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {}, status = 200;
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/experiments') body = [{ ...exp('A', 'Experiment A'), status: stopped ? 'stopped' : 'running' }];
    else if (path.endsWith('/experiments/A/results')) {
      if (resultsOk) body = { status: 'stopped', frozen: true, winner: null, shipped: false, analysis: analysis(['control', 'variant_b']) };
      else { if (stopped) failedOnceStopped++; status = 503; body = { message: 'The query took too long' }; }
    }
    else if (path.endsWith('/experiments/A/stop')) { stopped = true; body = { ...exp('A', 'Experiment A'), status: 'stopped' }; }
    else if (/\/(cohorts|funnels|retention|paths|events|sessions|dashboards)$/.test(path)) body = [];
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/experiments/A');
  await expect(page.getByText('Could not compute the results')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Experiment A' })).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Stop the experiment' }).getByRole('button', { name: 'Stop', exact: true }).click();
  await page.getByRole('dialog', { name: 'Stop for good?' }).getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Experiment stopped', { exact: true })).toBeVisible();
  await expect(page.getByText('Could not compute the results')).toBeVisible();
  await expect.poll(() => failedOnceStopped).toBe(1); // the page asks again after the stop: that answer must fail too, or no Retry is left to click
  resultsOk = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Undecided so far')).toBeVisible();
  await expect(page.getByText('Could not compute the results')).toHaveCount(0);
});

test('a stopped experiment can be deleted after a confirmation, a running one cannot; a broken split is said above the results', async ({ page }) => {
  let status = 'running';
  const deletes: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = {};
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [project];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/experiments') body = deletes.length ? [] : [{ ...exp('A', 'Experiment A'), status }];
    else if (path.endsWith('/experiments/A/results')) body = { status, frozen: status === 'stopped', analysis: { ...analysis(['control', 'variant_b']), sampleRatio: { expected: { control: 0.7, variant_b: 0.3 }, mismatch: true } } };
    else if (path.endsWith('/experiments/A') && req.method() === 'DELETE') { deletes.push(path); await route.fulfill({ status: 204 }); return; }
    else if (/\/(cohorts|funnels|retention|paths|events|sessions|dashboards|flags)$/.test(path)) body = [];
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/experiments/A');
  await expect(page.getByRole('alert')).toContainText('control 50% (70%), variant_b 50% (30%)');
  await expect(page.getByRole('button', { name: 'Stop', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  status = 'stopped';
  await page.reload();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete this experiment?' });
  await expect(dialog).toContainText('Experiment A');
  expect(deletes).toEqual([]);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(/\/experiments\?/);
  expect(deletes).toEqual(['/api/v1/projects/project-1/experiments/A']);
});
