import { expect, test, type Page } from '@playwright/test';

/**
 * Creating an API key limited to areas: the share links and project areas are offered, the project area is read only
 * (a key never changes the project), and what is ticked is what the server receives.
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

async function mockApi(page: Page, created: Record<string, unknown>[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let body: unknown = [];
    let status = 200;
    if (path === '/api/v1/me') body = me;
    else if (path === '/api/v1/organizations') body = me.organizations;
    else if (path === '/api/v1/projects') body = [{ ...project, role: 'owner' }];
    else if (path === '/api/v1/organizations/org-1') body = { id: 'org-1', name: 'Test organization', plan: null };
    else if (path === '/api/v1/projects/project-1/api-keys' && req.method() === 'POST') {
      const sent = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
      created.push(sent);
      status = 201;
      body = { id: 'key-1', name: sent.name, prefix: 'sk_abcd', scopes: sent.scopes, createdAt: '2026-12-01T10:00:00Z', lastUsedAt: null, revokedAt: null, secret: 'sk_secret_value' };
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('the key form offers share links and the project (read only), and sends what is ticked', async ({ page }) => {
  const created: Record<string, unknown>[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockApi(page, created);
  await page.goto('/settings/keys');
  await page.getByRole('button', { name: /new key|nouvelle clé/i }).click();
  await page.getByText(/limit to one area|limiter à un domaine/i).click();

  const sharing = page.locator('fieldset.area', { hasText: /share links|liens de partage/i });
  const projectArea = page.locator('fieldset.area', { hasText: /project settings|réglages du projet/i });
  await expect(sharing.getByRole('checkbox')).toHaveCount(2);
  await expect(projectArea.getByRole('checkbox')).toHaveCount(1);
  await expect(projectArea).toContainText(/read|lire/i);
  await expect(projectArea).not.toContainText(/write|écrire/i);

  // The default "read" wildcard is replaced by the two area scopes.
  await page.getByLabel(/^name|^nom/i).first().fill('agent');
  await page.getByRole('checkbox', { name: /^read/i }).first().uncheck();
  await sharing.getByRole('checkbox').nth(1).check();
  await projectArea.getByRole('checkbox').check();
  await page.getByRole('button', { name: /^create|^créer/i }).last().click();

  await expect(page.getByText('sk_secret_value')).toBeVisible();
  expect(created).toHaveLength(1);
  expect(created[0].name).toBe('agent');
  expect([...(created[0].scopes as string[])].sort()).toEqual(['project:read', 'sharing:write']);
  expect(errors).toEqual([]);
});
