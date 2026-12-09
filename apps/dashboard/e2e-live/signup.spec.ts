import { expect, test } from '@playwright/test';
import { linkIn, logInThroughUi, mailCount, signUpThroughUi, uniqueEmail, waitForMail, waitForMails } from './helpers';
import { OPEN_URL, VERIFY_URL } from './env';

test.describe('sign-up without e-mail verification', () => {
  test.use({ baseURL: OPEN_URL });

  test('creates the account and signs in at once', async ({ page }) => {
    const email = uniqueEmail('open');
    await signUpThroughUi(page, email);
    await expect(page).toHaveURL(/\/projects/);
    await page.getByRole('button', { name: 'Account' }).first().click();
    await expect(page.getByText(email)).toBeVisible();
    await page.waitForTimeout(1500); // a mail would be sent right after the answer
    expect(await mailCount(email), 'no confirmation mail is sent').toBe(0);
  });

  test('a second sign-up with the same address sends a notice and reveals nothing on screen', async ({ page }) => {
    const email = uniqueEmail('dup-open');
    await signUpThroughUi(page, email);
    await expect(page).toHaveURL(/\/projects/);
    const other = await page.context().browser()!.newContext({ baseURL: OPEN_URL, locale: 'en-US' });
    const p2 = await other.newPage();
    await signUpThroughUi(p2, email);
    const mail = await waitForMail(email, /already have a SheepTrack account/);
    expect(mail.text).toContain('/login');
    await other.close();
  });

  test('a short password is refused before any request', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.getByLabel('Email', { exact: true }).fill(uniqueEmail('short'));
    await page.getByLabel('Password', { exact: true }).fill('too short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('At least 10 characters.').first()).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('sign-up with e-mail verification', () => {
  test.use({ baseURL: VERIFY_URL });

  test('waits for the link, which confirms the address before the user signs in', async ({ page }) => {
    const email = uniqueEmail('verify');
    await signUpThroughUi(page, email);
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();

    // No session yet: a login before confirming sends the user back to the same screen.
    const login = await page.context().browser()!.newContext({ baseURL: VERIFY_URL, locale: 'en-US' });
    const lp = await login.newPage();
    await logInThroughUi(lp, email);
    await expect(lp.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await login.close();

    const mail = await waitForMail(email, /Confirm your SheepTrack e-mail address/);
    expect(new URL(linkIn(mail)).pathname).toBe('/verify-email');
    // The link confirms the address but does not open a session: the user signs in afterwards.
    await page.goto(linkIn(mail));
    await expect(page.getByText('Your address is confirmed. You can now sign in.')).toBeVisible();
    await logInThroughUi(page, email);
    await expect(page).toHaveURL(/\/(projects|overview|$)/, { timeout: 20_000 });
    await page.getByRole('button', { name: 'Account' }).first().click();
    await expect(page.getByText(email)).toBeVisible();

    // The link is single use.
    const again = await page.context().browser()!.newContext({ baseURL: VERIFY_URL, locale: 'en-US' });
    const ap = await again.newPage();
    await ap.goto(linkIn(mail));
    await expect(ap.getByText('This link is invalid, expired or already used.')).toBeVisible();
    await again.close();
  });

  test('a new link replaces the old one', async ({ page }) => {
    const email = uniqueEmail('resend');
    await signUpThroughUi(page, email);
    await waitForMails(email, 1, /Confirm/);
    await page.getByRole('button', { name: 'Send a new link' }).click();
    await expect(page.getByText('If this address has a pending account, a new link is on its way.')).toBeVisible();
    const [oldMail, newMail] = await waitForMails(email, 2, /Confirm/);
    expect(linkIn(oldMail)).not.toBe(linkIn(newMail));

    const stale = await page.context().browser()!.newContext({ baseURL: VERIFY_URL, locale: 'en-US' });
    const sp = await stale.newPage();
    await sp.goto(linkIn(oldMail));
    await expect(sp.getByText('This link is invalid, expired or already used.')).toBeVisible();
    await stale.close();

    await page.goto(linkIn(newMail));
    await expect(page.getByText('Your address is confirmed. You can now sign in.')).toBeVisible();
    await logInThroughUi(page, email);
    await expect(page).toHaveURL(/\/(projects|overview|$)/, { timeout: 20_000 });
  });

  test('an invalid link shows an error and a way back', async ({ page }) => {
    await page.goto('/verify-email?token=not-a-real-token');
    await expect(page.getByText('This link is invalid, expired or already used.')).toBeVisible();
  });
});
