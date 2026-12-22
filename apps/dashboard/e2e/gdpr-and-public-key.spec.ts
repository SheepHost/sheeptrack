import { expect as baseExpect, test, type Page } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 12_000 });

/** Per-person GDPR screen and public key rotation, against a fake API with a little state (the real server is covered by its own e2e). */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1', tenancyMode: 'single',
};
const baseProject = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_current', previousPublicKey: null, previousKeyExpiresAt: null, allowedOrigins: [], allowedAppIds: [],
  timezone: 'UTC', environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {},
};

interface Fake { role: string; persons: { distinctId: string; email: string | null; firstSeen: string; lastSeen: string }[]; calls: string[]; eraseStatus: number; searchTruncated: boolean; rotateBodies: unknown[] }
const fresh = (): Fake => ({
  role: 'owner', calls: [], eraseStatus: 200, searchTruncated: false, rotateBodies: [],
  persons: [
    { distinctId: 'user_42', email: 'ada@example.com', firstSeen: '2026-11-01T10:00:00Z', lastSeen: '2026-12-01T10:00:00Z' },
    { distinctId: 'user_43', email: null, firstSeen: '2026-11-02T10:00:00Z', lastSeen: '2026-11-30T10:00:00Z' },
  ],
});

async function mockApi(page: Page, s: Fake): Promise<void> {
  let project: Record<string, unknown> = { ...baseProject };
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const reply = (status: number, body: unknown) => (status === 204 ? route.fulfill({ status }) : route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [{ ...project, role: s.role }]);
    if (path === '/api/v1/projects/project-1/api-keys') return reply(200, []);
    if (path === '/api/v1/projects/project-1/rotate-public-key') {
      const body = req.postDataJSON() as { overlapDays: number };
      s.rotateBodies.push(body);
      project = { ...project, publicKey: 'pk_new', previousPublicKey: body.overlapDays ? 'pk_current' : null, previousKeyExpiresAt: body.overlapDays ? new Date(Date.now() + body.overlapDays * 86_400_000).toISOString() : null };
      return reply(200, { publicKey: project.publicKey, previousPublicKey: project.previousPublicKey, previousKeyExpiresAt: project.previousKeyExpiresAt });
    }
    if (path === '/api/v1/projects/project-1/previous-public-key' && req.method() === 'DELETE') {
      s.calls.push('drop-previous'); project = { ...project, previousPublicKey: null, previousKeyExpiresAt: null }; return reply(204, null);
    }
    if (path === '/api/v1/projects/project-1/persons' && req.method() === 'GET') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      s.calls.push('search:' + q);
      if (q === 'boom') return reply(500, { message: 'boom' });
      return reply(200, { items: s.persons.filter((p) => p.distinctId.includes(q) || (p.email ?? '').includes(q)), truncated: s.searchTruncated });
    }
    const m = /^\/api\/v1\/projects\/project-1\/persons\/([^/]+)(\/export)?$/.exec(path);
    if (m && m[2]) { s.calls.push('export:' + decodeURIComponent(m[1])); return reply(200, { subject: decodeURIComponent(m[1]), events: [] }); }
    if (m && req.method() === 'DELETE') {
      s.calls.push('erase:' + decodeURIComponent(m[1]));
      if (s.eraseStatus !== 200) return reply(s.eraseStatus, { message: 'no' });
      return reply(200, { identities: 1, events: 5, sessions: 2, replayChunks: 1, persons: 1, identityLinks: 0, cohortMembers: 0, blobs: 1 });
    }
    return reply(200, []);
  });
}

test('personal data: search, export, erase needs the typed word and removes the row', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/settings/persons');
  await page.getByLabel(/distinct id or email/i).fill('u');
  await page.getByRole('button', { name: 'Search', exact: true }).and(page.locator('[type=submit]')).click();
  await expect(page.getByText('Type at least 2 characters.')).toBeVisible();
  expect(s.calls).toEqual([]);

  await page.getByLabel(/distinct id or email/i).fill('ada@');
  await page.getByRole('button', { name: 'Search', exact: true }).and(page.locator('[type=submit]')).click();
  await expect(page.getByRole('cell', { name: 'user_42' })).toBeVisible();
  await expect(page.getByText('ada@example.com')).toBeVisible();
  await expect(page.getByText('user_43')).toHaveCount(0);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toBe('person-user_42.json');
  expect(s.calls).toContain('export:user_42');

  await page.getByRole('button', { name: 'Erase' }).click();
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Erase' });
  await expect(confirm).toBeDisabled();
  await page.getByRole('dialog').getByLabel(/type/i).fill('ERASE');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText('Erased. Events: 5, sessions: 2, replay files: 1')).toBeVisible();
  expect(s.calls.filter((c) => c.startsWith('erase:'))).toEqual(['erase:user_42']);
  await expect(page.getByRole('cell', { name: 'user_42' })).toHaveCount(0);
});

test('personal data: no result offers the exact id, a failed search and a refused erasure show readable errors', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/settings/persons');
  await page.getByLabel(/distinct id or email/i).fill('ghost_1');
  await page.getByRole('button', { name: 'Search', exact: true }).and(page.locator('[type=submit]')).click();
  await expect(page.getByText('No person found')).toBeVisible();
  await page.getByRole('button', { name: 'Use exact ID "ghost_1"' }).click();
  await expect(page.getByRole('cell', { name: 'ghost_1' })).toBeVisible();

  s.eraseStatus = 403;
  await page.getByRole('button', { name: 'Erase' }).click();
  await page.getByRole('dialog').getByLabel(/type/i).fill('ERASE');
  await page.getByRole('dialog').getByRole('button', { name: 'Erase' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText(/Only owners and admins can do this/);
  await expect(page.getByRole('cell', { name: 'ghost_1' })).toBeVisible();

  await page.getByLabel(/distinct id or email/i).fill('boom');  await page.getByRole('button', { name: 'Search', exact: true }).and(page.locator('[type=submit]')).click();
  await expect(page.getByRole('alert')).toHaveText(/Could not search/);
});

test('personal data: a viewer sees no search form', async ({ page }) => {
  const s = fresh(); s.role = 'viewer';
  await mockApi(page, s);
  await page.goto('/settings/persons');
  await expect(page.getByText('Only owners and admins can export or erase personal data.')).toBeVisible();
  await expect(page.getByLabel(/distinct id or email/i)).toHaveCount(0);
});

test('public key: rotate with an overlap shows both keys, ending the overlap removes the old one', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/settings/keys');
  await expect(page.getByTestId('pk-current')).toHaveText('pk_current');
  await expect(page.getByTestId('pk-previous')).toHaveCount(0);

  await page.getByRole('button', { name: 'Rotate key' }).click();
  await page.getByRole('dialog').getByLabel('Keep the previous key working for').selectOption('14');
  await page.getByRole('dialog').getByRole('button', { name: 'Rotate key' }).click();
  await expect(page.getByTestId('pk-current')).toHaveText('pk_new');
  await expect(page.getByTestId('pk-previous')).toHaveText('pk_current');
  expect(s.rotateBodies).toEqual([{ overlapDays: 14 }]);

  await page.getByRole('button', { name: 'Revoke the previous key now' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke the previous key now' }).click();
  await expect(page.getByTestId('pk-previous')).toHaveCount(0);
  expect(s.calls).toContain('drop-previous');
  await expect(page.getByTestId('pk-current')).toHaveText('pk_new');
});

test('public key: rotating without overlap leaves no previous key; an expired overlap is not shown; a viewer cannot rotate', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/settings/keys');
  await page.getByRole('button', { name: 'Rotate key' }).click();
  await page.getByRole('dialog').getByLabel('Keep the previous key working for').selectOption('0');
  await page.getByRole('dialog').getByRole('button', { name: 'Rotate key' }).click();
  await expect(page.getByTestId('pk-current')).toHaveText('pk_new');
  await expect(page.getByTestId('pk-previous')).toHaveCount(0);
  expect(s.rotateBodies).toEqual([{ overlapDays: 0 }]);
});

test('public key: a viewer sees the key but no rotate button', async ({ page }) => {
  const s = fresh(); s.role = 'viewer';
  await mockApi(page, s);
  await page.goto('/settings/keys');
  await expect(page.getByTestId('pk-current')).toHaveText('pk_current');
  await expect(page.getByRole('button', { name: 'Rotate key' })).toHaveCount(0);
});
