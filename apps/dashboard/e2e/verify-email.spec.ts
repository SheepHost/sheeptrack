import { expect, test, type Page } from '@playwright/test';

/** The e-mail link confirms the address and opens no session: the page points to the sign-in form. */
async function mockApi(page: Page, verify: { status: number }, calls: string[]): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push(`${route.request().method()} ${path}`);
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/auth/verify-email') return verify.status === 200 ? reply(200, { verified: true }) : reply(verify.status, { message: 'Verification link invalid or expired' });
    if (path === '/api/v1/auth/config') return reply(200, { signupAllowed: true, oidcEnabled: false, tenancyMode: 'multi', emailVerificationRequired: true, playerOrigin: null });
    if (path === '/api/v1/me') return reply(401, { message: 'Unauthorized' });
    return reply(200, []);
  });
}

test('valid link: address confirmed, no session requested, link to sign in', async ({ page }) => {
  const calls: string[] = [];
  await mockApi(page, { status: 200 }, calls);
  await page.goto('/login/verify-email?token=abc');
  await expect(page.getByText('Your address is confirmed. You can now sign in.')).toBeVisible();
  await page.waitForTimeout(1500); // the old page redirected to the app after about a second
  expect(page.url()).toContain('/login/verify-email');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(calls.filter((c) => c === 'POST /api/v1/auth/verify-email')).toHaveLength(1);
});

test('invalid link: an error and a form to ask for a new link', async ({ page }) => {
  await mockApi(page, { status: 404 }, []);
  await page.goto('/login/verify-email?token=bad');
  await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  await expect(page.getByRole('button', { name: 'Send a new link' })).toBeVisible();
});
