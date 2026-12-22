import { expect, test, type Page } from '@playwright/test';

/** Settings > Project > Data retention with the extended_replay module, against a fake API. */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const baseProject = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {}, retentionReplayExtendedDays: null as number | null,
};
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

interface Fake { project: typeof baseProject; owned: boolean; putStatus: number; modulesStatus: number; puts: unknown[]; deletes: number; patches: unknown[] }
const fresh = (over: Partial<Fake> = {}): Fake => ({ project: { ...baseProject }, owned: true, putStatus: 200, modulesStatus: 200, puts: [], deletes: 0, patches: [], ...over });

async function open(page: Page, s: Fake): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname, method = req.method();
    if (path === '/api/v1/me') return route.fulfill(json(me));
    if (path === '/api/v1/organizations') return route.fulfill(json(me.organizations));
    if (path === '/api/v1/organizations/org-1/modules') {
      return s.modulesStatus === 200 ? route.fulfill(json({ modules: { ai_replay: false, extended_replay: s.owned }, info: {}, license: null })) : route.fulfill(json({ message: 'boom' }, s.modulesStatus));
    }
    if (path === '/api/v1/projects') return route.fulfill(json([s.project]));
    if (path === '/api/v1/projects/project-1' && method === 'PATCH') { const b = req.postDataJSON(); s.patches.push(b); Object.assign(s.project, b); return route.fulfill(json(s.project)); }
    if (path === '/api/v1/projects/project-1/extended-replay') {
      if (method === 'PUT') {
        s.puts.push(req.postDataJSON());
        if (s.putStatus !== 200) return route.fulfill(json({ statusCode: s.putStatus, error: 'module_required', module: 'extended_replay' }, s.putStatus));
        s.project.retentionReplayExtendedDays = (req.postDataJSON() as { days: number }).days;
        return route.fulfill(json(s.project));
      }
      if (method === 'DELETE') { s.deletes++; s.project.retentionReplayExtendedDays = null; return route.fulfill(json(s.project)); }
    }
    return route.fulfill(json({}));
  });
  await page.goto('/settings/project?project=project-1');
  await expect(page.getByRole('heading', { name: /Data retention|Conservation des données/ })).toBeVisible({ timeout: 20_000 });
}
const extField = (page: Page) => page.getByLabel(/Extended replay retention|Conservation longue des replays/);
const replayField = (page: Page) => page.getByLabel(/Replay retention \(days\)|Rétention des replays/);
const save = (page: Page) => page.getByRole('button', { name: /Save retention|Enregistrer la conservation/ });

test('with the module: bounds are checked, a valid duration is saved through its own route, and it can be removed', async ({ page }) => {
  const s = fresh();
  await open(page, s);
  await expect(extField(page)).toBeVisible();
  await expect(save(page)).toBeDisabled();
  for (const bad of ['90', '731', '0', '1.5', 'abc']) {
    await extField(page).fill(bad);
    await expect(page.getByText(/between 91 and 730|entre 91 et 730/).first()).toBeVisible();
    await expect(save(page)).toBeDisabled();
  }
  await extField(page).fill('91');
  await expect(save(page)).toBeEnabled();
  await extField(page).fill('730');
  await save(page).click();
  await expect.poll(() => s.puts).toEqual([{ days: 730 }]);
  expect(s.patches).toEqual([]); // nothing else changed: no PATCH
  await expect(extField(page)).toHaveValue('730');
  await expect(save(page)).toBeDisabled();
  await page.screenshot({ path: 'test-results/extended-replay-owned.png' });
  await extField(page).fill('');
  await save(page).click();
  const sheet = page.getByRole('dialog'); // back to the base duration: replays older than it are deleted, so it asks first
  await expect(sheet).toContainText('730 → 7');
  expect(s.deletes).toBe(0);
  await sheet.getByRole('button', { name: /Save retention|Enregistrer la conservation/ }).click();
  await expect.poll(() => s.deletes).toBe(1);
  await expect(extField(page)).toHaveValue('');
});

test('with the module: a change to the base duration and to the extended one are saved together, base capped at 90 days', async ({ page }) => {
  const s = fresh();
  await open(page, s);
  await replayField(page).fill('91');
  await expect(page.getByText(/between 1 and 90|entre 1 et 90/).first()).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await replayField(page).fill('90');
  await extField(page).fill('365');
  await save(page).click();
  await expect.poll(() => s.puts).toEqual([{ days: 365 }]);
  expect(s.patches).toEqual([{ retentionReplayDays: 90 }]);
});

test('without the module: no field, a pointer to the plans, and a saved duration is shown as inactive', async ({ page }) => {
  const s = fresh({ owned: false, project: { ...baseProject, retentionReplayExtendedDays: 365 } });
  await open(page, s);
  await expect(page.getByTestId('ext-locked')).toBeVisible();
  await expect(page.getByTestId('ext-locked').getByRole('link')).toHaveAttribute('href', /\/organization\?.*tab=plan/);
  await expect(page.getByTestId('ext-lapsed')).toContainText('365');
  await expect(page.getByTestId('ext-lapsed')).toContainText('7');
  await expect(extField(page)).toHaveCount(0);
  await page.screenshot({ path: 'test-results/extended-replay-locked.png' });
});

test('the module check failing leaves the field out; the server answering 402 on save shows a readable message', async ({ page }) => {
  const failed = fresh({ modulesStatus: 500 });
  await open(page, failed);
  await expect(extField(page)).toHaveCount(0);
  await expect(page.getByTestId('ext-locked')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const s = fresh({ putStatus: 402 });
  await open(page, s);
  await extField(page).fill('200');
  await save(page).click();
  await expect(page.getByText(/not part of your plan|pas inclus dans votre plan/)).toBeVisible();
  expect(s.project.retentionReplayExtendedDays).toBeNull();
});

test('a project from before the 90 days cap keeps its longer base duration and can save other fields', async ({ page }) => {
  const s = fresh({ owned: false, project: { ...baseProject, retentionReplayDays: 365 } });
  await open(page, s);
  await expect(replayField(page)).toHaveValue('365');
  await page.getByLabel(/Events retention|Rétention des événements/).fill('60');
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => s.patches).toEqual([{ retentionEventsDays: 60 }]);
  await replayField(page).fill('366');
  await expect(save(page)).toBeDisabled();
});
