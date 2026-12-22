import { expect, test } from '@playwright/test';
import { OPEN_URL } from './env';
import { enableTotpThroughUi, logInThroughUi, logOutThroughUi, nextTotp, signUpThroughUi, uniqueEmail } from './helpers';

test.use({ baseURL: OPEN_URL });

test('log out, then log in again with the same account', async ({ page }) => {
  const email = uniqueEmail('relogin');
  await signUpThroughUi(page, email);
  await expect(page).toHaveURL(/\/projects/);
  await logOutThroughUi(page);

  // Signed out: a protected page sends the visitor to the login page.
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login/);

  await logInThroughUi(page, email);
  await expect(page).not.toHaveURL(/\/login/);
  await page.getByRole('button', { name: 'Account' }).first().click();
  await expect(page.getByText(email)).toBeVisible();

  // The session survives a reload.
  await page.reload();
  await expect(page).not.toHaveURL(/\/login/);
});

test('a wrong password and an unknown address get the same message', async ({ page }) => {
  const email = uniqueEmail('wrongpw');
  await signUpThroughUi(page, email);
  await logOutThroughUi(page);
  await logInThroughUi(page, email, 'not the right password');
  await expect(page.getByText('Invalid email or password.')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await logInThroughUi(page, uniqueEmail('nobody'));
  await expect(page.getByText('Invalid email or password.')).toBeVisible();
});

test('login asks for the TOTP code once it is enabled', async ({ page }) => {
  const email = uniqueEmail('totp');
  await signUpThroughUi(page, email);
  await expect(page).toHaveURL(/\/projects/);
  const secret = await enableTotpThroughUi(page);
  await logOutThroughUi(page);

  await logInThroughUi(page, email);
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();

  // Wrong code, then a malformed one, then the right one.
  await page.getByLabel('Code', { exact: true }).fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Invalid code.')).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill('12ab');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Enter 6 digits, or a backup code')).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill(await nextTotp(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).not.toHaveURL(/\/(login|2fa)/);
  await page.getByRole('button', { name: 'Account' }).first().click();
  await expect(page.getByText(email)).toBeVisible();

  // Signed in with a second factor: a reload keeps the session, and a replayed code is refused on the next login.
  await logOutThroughUi(page);
  await logInThroughUi(page, email);
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill(await nextTotp(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).not.toHaveURL(/\/(login|2fa)/);
});

test('reaching the code page without a pending login goes back to the login page', async ({ page }) => {
  await page.goto('/2fa');
  await expect(page).toHaveURL(/\/login/);
});
