import { expect, test, type Browser, type Page } from '@playwright/test';
import { OPEN_URL } from './env';
import { linkIn, logOutThroughUi, PASSWORD, signUpThroughUi, uniqueEmail, waitForMail } from './helpers';

test.use({ baseURL: OPEN_URL });

async function guestPage(browser: Browser): Promise<Page> {
  return (await browser.newContext({ baseURL: OPEN_URL, locale: 'en-US' })).newPage();
}

/** Signs a fresh owner up and sends an invitation from the organization page; returns the mail's link. */
async function invite(owner: Page, guestEmail: string): Promise<string> {
  await owner.goto('/organization');
  await owner.getByRole('button', { name: 'Invite someone' }).click();
  await owner.getByLabel('Email', { exact: true }).fill(guestEmail);
  await owner.getByRole('button', { name: 'Send invitation' }).click();
  await expect(owner.getByText('Invitation sent')).toBeVisible();
  await expect(owner.getByRole('cell', { name: guestEmail })).toBeVisible();
  return linkIn(await waitForMail(guestEmail));
}

test('invitation of a new address: the link creates the account', async ({ page, browser }) => {
  await signUpThroughUi(page, uniqueEmail('owner'), { org: 'Inviting Org' });
  await expect(page).toHaveURL(/\/projects/);
  const guestEmail = uniqueEmail('newguest');
  const link = await invite(page, guestEmail);
  expect(new URL(link).pathname).toMatch(/^\/invitation\//);

  const guest = await guestPage(browser);
  await guest.goto(link);
  await expect(guest.getByRole('heading', { name: 'Accept invitation' })).toBeVisible();
  // A short password is refused by the server and shown as a hint.
  await guest.getByLabel('Password', { exact: true }).fill('short');
  await guest.getByRole('button', { name: 'Join the organization' }).click();
  await expect(guest.getByText('At least 10 characters.')).toBeVisible();
  await guest.getByLabel('Name (optional)', { exact: true }).fill('New Guest');
  await guest.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await guest.getByRole('button', { name: 'Join the organization' }).click();
  await expect(guest).not.toHaveURL(/\/invitation/);
  await guest.getByRole('button', { name: 'Account' }).first().click();
  await expect(guest.getByText(guestEmail)).toBeVisible();

  // The link is single use, and the owner now sees a member instead of a pending invitation.
  const reuse = await guestPage(browser);
  await reuse.goto(link);
  await reuse.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await reuse.getByRole('button', { name: 'Join the organization' }).click();
  await expect(reuse.getByText('This invitation is invalid or expired.')).toBeVisible();
  await page.goto('/organization');
  await expect(page.getByText('No pending invitation')).toBeVisible();
  await expect(page.getByRole('cell', { name: guestEmail })).toBeVisible();
});

test('invitation of an existing account: sign in, then join', async ({ page, browser }) => {
  const guestEmail = uniqueEmail('oldguest');
  const guest = await guestPage(browser);
  await signUpThroughUi(guest, guestEmail, { org: 'Guest Own Org' });
  await expect(guest).toHaveURL(/\/projects/);
  await logOutThroughUi(guest);

  await signUpThroughUi(page, uniqueEmail('owner2'), { org: 'Inviting Org 2' });
  await expect(page).toHaveURL(/\/projects/);
  const link = await invite(page, guestEmail);

  // Signed out, the link first asks for a sign-in and brings the user back to the invitation.
  await guest.goto(link);
  await guest.getByRole('button', { name: 'Join the organization' }).click();
  await expect(guest).toHaveURL(/\/login/);
  await guest.getByLabel('Email', { exact: true }).fill(guestEmail);
  await guest.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await guest.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(guest).toHaveURL(/\/invitation\//);
  await guest.getByRole('button', { name: 'Join the organization' }).click();
  await expect(guest).not.toHaveURL(/\/invitation/);

  await page.goto('/organization');
  await expect(page.getByRole('cell', { name: guestEmail })).toBeVisible();
  await expect(page.getByText('No pending invitation')).toBeVisible();
});

test('an invitation for another address is refused to a signed-in user', async ({ page, browser }) => {
  await signUpThroughUi(page, uniqueEmail('owner3'), { org: 'Inviting Org 3' });
  await expect(page).toHaveURL(/\/projects/);
  const link = await invite(page, uniqueEmail('intended'));

  const other = await guestPage(browser);
  await signUpThroughUi(other, uniqueEmail('someoneelse'));
  await expect(other).toHaveURL(/\/projects/);
  await other.goto(link);
  await other.getByRole('button', { name: 'Join the organization' }).click();
  await expect(other.getByText('This invitation is for another email address.')).toBeVisible();
});
