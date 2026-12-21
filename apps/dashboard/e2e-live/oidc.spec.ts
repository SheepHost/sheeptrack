import { expect, test, type Page } from '@playwright/test';
import { OPEN_URL } from './env';
import { enableTotpThroughUi, logInThroughUi, logOutThroughUi, nextTotp, ownerSql, signUpThroughUi } from './helpers';

// dex (deploy/dev/dex.yaml) has two fixed users, both with the password "password". Their accounts are removed first so a run can repeat.
const ALICE = 'alice@example.com';
const BOB = 'bob@example.com';

test.use({ baseURL: OPEN_URL });
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => { await ownerSql('delete from users where email = any($1)', [[ALICE, BOB]]); });

/** Goes through dex's login form (the button on the login page leaves the app). */
async function ssoThroughDex(page: Page, email: string): Promise<void> {
  await page.getByRole('link', { name: 'Sign in with SSO' }).click();
  await page.locator('input[name=login]').fill(email);
  await page.locator('input[name=password]').fill('password');
  await page.locator('#submit-login').click();
}

test('first SSO login creates the account, then TOTP is asked after SSO', async ({ page }) => {
  await page.goto('/login');
  await ssoThroughDex(page, ALICE);
  await expect(page).toHaveURL(new RegExp(`^${OPEN_URL}/(projects|overview)?`));
  await expect(page.getByRole('button', { name: 'Account' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).first().click();
  await expect(page.getByText(ALICE)).toBeVisible();

  const secret = await enableTotpThroughUi(page);
  await logOutThroughUi(page);

  await page.goto('/login');
  await ssoThroughDex(page, ALICE);
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();
  await expect(page.getByText('Your identity provider confirmed you.')).toBeVisible();

  await page.getByLabel('Code', { exact: true }).fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Invalid code.')).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill(await nextTotp(secret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.getByRole('button', { name: 'Account' }).first().click();
  await expect(page.getByText(ALICE)).toBeVisible();
});

test('an SSO login is never linked to a password account by address; linking is explicit', async ({ page }) => {
  await signUpThroughUi(page, BOB, { name: 'Bob' });
  await expect(page).toHaveURL(/\/projects/);
  await logOutThroughUi(page);

  // The identity provider vouches for bob@example.com, but the password account has not linked it: refused.
  await page.goto('/login');
  await ssoThroughDex(page, BOB);
  await expect(page).toHaveURL(/\/login\?sso=account_exists/);
  await expect(page.getByRole('alert')).toContainText('An account already exists for this email');
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login/);

  // Signed in with the password, the owner links the identity from the account page.
  await logInThroughUi(page, BOB);
  await expect(page).toHaveURL(/\/projects|\/overview|\/$/);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Link my SSO identity' }).click();
  await page.locator('input[name=login]').fill(BOB);
  await page.locator('input[name=password]').fill('password');
  await page.locator('#submit-login').click();
  await expect(page).toHaveURL(/\/account\?sso=linked/);
  await expect(page.getByText('Your SSO identity is linked to this account.')).toBeVisible();
  await logOutThroughUi(page);

  // Now SSO signs bob in.
  await page.goto('/login');
  await ssoThroughDex(page, BOB);
  await expect(page.getByRole('button', { name: 'Account' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).first().click();
  await expect(page.getByText(BOB)).toBeVisible();
});
