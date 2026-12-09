import { expect, test, type Page } from '@playwright/test';

/** TOTP backup codes in the browser: regenerate on the account page, and sign in with a backup code. The API is mocked. */
const me = (backupCodesRemaining?: number) => ({
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User', totpEnabled: true, ...(backupCodesRemaining === undefined ? {} : { backupCodesRemaining }) },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
});
const codes = Array.from({ length: 10 }, (_, i) => `aaaa${i}-bbbb${i}`);

async function mockApi(page: Page, opts: { signedIn: boolean; left?: number; accept?: (code: string) => boolean }) {
  const calls: { path: string; body: any }[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
    if (req.method() !== 'GET') calls.push({ path, body });
    const reply = (status: number, b: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (path === '/api/v1/auth/config') return reply(200, { signupAllowed: false, oidcEnabled: false, tenancyMode: 'single' });
    if (path === '/api/v1/me') return opts.signedIn ? reply(200, me(opts.left)) : reply(401, { message: 'no session' });
    if (path === '/api/v1/auth/login') {
      if (!body.totp) return reply(401, { statusCode: 401, message: 'TOTP code required', totpRequired: true });
      return opts.accept?.(body.totp) ? reply(200, me(9)) : reply(401, { message: 'Invalid TOTP code' });
    }
    if (path === '/api/v1/auth/totp/backup-codes') return body.code === '123456' ? reply(200, { backupCodes: codes }) : reply(401, { message: 'Invalid TOTP code' });
    if (path === '/api/v1/organizations') return reply(200, me().organizations);
    return reply(200, []);
  });
  return calls;
}

test('account: shows the codes left, a wrong app code is refused, new codes are shown once', async ({ page }) => {
  const calls = await mockApi(page, { signedIn: true, left: 0 });
  await page.goto('/account');
  await expect(page.getByTestId('backup-left')).toContainText('No backup codes left');

  await page.getByRole('button', { name: 'Generate new codes' }).click();
  await page.getByLabel('Code').fill('000000');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Invalid code');
  await expect(page.getByTestId('backup-codes')).toHaveCount(0);

  // a backup-code-shaped value is refused before any request
  await page.getByLabel('Code').fill('abcde-fghjk');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('6-digit');
  expect(calls.filter((c) => c.path.endsWith('/backup-codes')).map((c) => c.body.code)).toEqual(['000000']);

  await page.getByLabel('Code').fill('123 456');
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const list = page.getByTestId('backup-codes');
  await expect(list.locator('li')).toHaveCount(10);
  await expect(list).toContainText('aaaa0-bbbb0');
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();

  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByTestId('backup-codes')).toHaveCount(0);
  await expect(page.getByTestId('backup-left')).toContainText('Backup codes left: 10');
  await page.reload(); // nothing keeps the codes across a reload; the count comes from the server
  await expect(page.getByTestId('backup-codes')).toHaveCount(0);
});

test('sign-in: the second step takes a backup code with a dash and capitals, and says so when it is refused', async ({ page }) => {
  const calls = await mockApi(page, { signedIn: false, accept: (c) => c.toLowerCase() === 'abcde-fghjk' });
  await page.goto('/login');
  await page.getByLabel('Email').fill('test@sheeptrack.local');
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: /sign in|log in/i }).first().click();
  await expect(page).toHaveURL(/\/2fa/);

  await page.getByLabel('Code').fill('nope');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toContainText('backup code');
  await page.getByLabel('Code').fill('zzzzz-zzzzz');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toContainText('Invalid code');

  await page.getByLabel('Code').fill('ABCDE-FGHJK');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).not.toHaveURL(/\/2fa/);
  expect(calls.filter((c) => c.path === '/api/v1/auth/login').map((c) => c.body.totp)).toEqual([undefined, 'zzzzz-zzzzz', 'ABCDE-FGHJK']);
});
