import { expect, test, type Page, type Route } from '@playwright/test';

/** Organization > Data (export, deletion with a grace period) and the password form of My account, against a fake API with a little state. */
interface Fake { role: string; scheduledAt: string | null; exports: Array<{ id: string; bytes: number; createdAt: string }>; calls: string[]; passwordBodies: unknown[] }

async function mockApi(page: Page, s: Fake): Promise<string[]> {
  const errs: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text())) errs.push(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => errs.push((e.stack ?? e.message).slice(0, 1500)));
  const orgs = [{ id: 'org-1', name: 'Acme', role: s.role }];
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api/v1', '');
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: status === 204 ? '' : JSON.stringify(body) });
    if (path === '/me') return reply(200, { user: { id: 'u-1', email: 'me@acme.test', name: 'Me', totpEnabled: false, hasPassword: true }, organizations: orgs, currentOrganizationId: 'org-1', tenancyMode: 'multi', isOperator: false });
    if (path === '/organizations') return reply(200, orgs);
    if (path === '/organizations/org-1') return reply(200, { id: 'org-1', name: 'Acme', plan: null, deletionScheduledAt: s.scheduledAt });
    if (path === '/auth/config') return reply(200, { signupAllowed: false, oidcEnabled: false, tenancyMode: 'multi' });
    if (path === '/auth/change-password') {
      s.passwordBodies.push(req.postDataJSON());
      return s.passwordBodies.length === 1 ? reply(401, { message: 'Invalid credentials' }) : reply(204, null);
    }
    if (path === '/organizations/org-1/exports') return reply(200, s.exports);
    if (path === '/organizations/org-1/export') {
      s.calls.push('export');
      s.exports = [{ id: '20261222-abcdef', bytes: 3_400_000, createdAt: '2026-12-22T09:00:00Z' }];
      return reply(201, { id: '20261222-abcdef', bytes: 3_400_000, eventsTruncated: false });
    }
    if (path === '/organizations/org-1/deletion') {
      if (req.method() !== 'GET') s.calls.push(req.method());
      if (req.method() === 'POST') s.scheduledAt = '2027-01-05T10:00:00Z';
      if (req.method() === 'DELETE') { s.scheduledAt = null; return reply(204, null); }
      return reply(200, { pending: !!s.scheduledAt, requestedAt: s.scheduledAt, scheduledAt: s.scheduledAt, graceDays: 14 });
    }
    return reply(200, []);
  });
  return errs;
}
const fresh = (role = 'owner'): Fake => ({ role, scheduledAt: null, exports: [], calls: [], passwordBodies: [] });

test('an owner exports the organization, schedules its deletion by typing its name, then cancels it', async ({ page }) => {
  const s = fresh(), errs = await mockApi(page, s);
  await page.goto('/organization?tab=data');
  await expect(page.getByText('No archive yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Create an export' }).click();
  await expect(page.getByRole('link', { name: /Download the archive/ })).toHaveAttribute('href', '/api/v1/organizations/org-1/exports/20261222-abcdef');

  await page.getByRole('button', { name: 'Delete the organization' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete the organization' });
  await expect(dialog).toContainText('in 14 day(s)');
  await expect(dialog.getByRole('button', { name: 'Delete the organization' })).toBeDisabled();
  expect(s.calls).toEqual(['export']); // nothing before the confirmation
  await dialog.getByRole('textbox').fill('Acme');
  await dialog.getByRole('button', { name: 'Delete the organization' }).click();
  await expect(page.locator('[data-test=deletion-notice]')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel the deletion' }).click();
  await expect(page.locator('[data-test=deletion-notice]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete the organization' })).toBeVisible();
  expect(s.calls).toEqual(['export', 'POST', 'DELETE']);
  expect(errs).toEqual([]);
});

test('an administrator sees a planned deletion but cannot act on it', async ({ page }) => {
  const s = { ...fresh('admin'), scheduledAt: '2027-01-05T10:00:00Z' };
  await mockApi(page, s);
  await page.goto('/organization?tab=data');
  await expect(page.locator('[data-test=deletion-notice]')).toBeVisible();
  await expect(page.getByText('Only owners can export or delete the organization.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel the deletion' })).toHaveCount(0);
});

test('my account: a wrong current password is said under its field, then the change goes through', async ({ page }) => {
  const s = fresh(), errs = await mockApi(page, s);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Change my password' }).click();
  await page.getByLabel('Current password').fill('not the one');
  await page.getByLabel('New password').fill('a brand new one');
  await page.getByLabel('Confirm the password').fill('a brand new one');
  await page.getByRole('button', { name: 'Save the password' }).click();
  await expect(page.getByText('The current password is wrong.')).toBeVisible();
  await page.getByLabel('Current password').fill('the right one');
  await page.getByRole('button', { name: 'Save the password' }).click();
  await expect(page.getByText('Password changed. Your other devices are signed out.')).toBeVisible();
  expect(s.passwordBodies.at(-1)).toEqual({ currentPassword: 'the right one', password: 'a brand new one' });
  expect(errs).toEqual([]);
});
