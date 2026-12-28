import { expect, test, type Page } from '@playwright/test';

/** "Continue with Google" against a mocked API: the server says the instance provider is Google. Google itself is never called. */
interface Fake { signupAllowed?: boolean; provider?: 'google' | null; user?: object; linkStatus?: number; orgSso?: boolean }
async function mockApi(page: Page, o: Fake = {}): Promise<string[]> {
  const calls: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '');
    calls.push(`${route.request().method()} ${path}${url.search}`);
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/auth/config') return reply(200, { signupAllowed: o.signupAllowed ?? true, oidcEnabled: true, oidcProvider: o.provider === undefined ? 'google' : o.provider, orgSsoEnabled: !!o.orgSso, tenancyMode: 'multi', playerOrigin: null });
    if (path === '/auth/oidc/login') return route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>provider</h1>' });
    if (path === '/me/oidc/link') return reply(o.linkStatus ?? 200, { url: '/api/v1/auth/oidc/login?linking=1' });
    if (path === '/me') return o.user ? reply(200, { user: o.user, organizations: [{ id: 'o', name: 'Acme', role: 'owner' }], currentOrganizationId: 'o', tenancyMode: 'multi' }) : reply(401, { message: 'Unauthorized' });
    if (/^\/organizations\/[^/]+$/.test(path)) return reply(200, { id: 'o', name: 'Acme', plan: null });
    return reply(200, []);
  });
  return calls;
}
const google = (page: Page) => page.getByRole('link', { name: 'Continue with Google' });

for (const scheme of ['light', 'dark'] as const) {
  test(`phone, ${scheme}: the button follows Google's colours and sizes on sign-in and sign-up, and leaves for the provider`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: scheme, locale: 'en-US' });
    const page = await context.newPage();
    const calls = await mockApi(page);
    await page.goto('/login?redirect=%2Fflags');
    const button = google(page);
    await expect(button).toBeVisible();
    const css = await button.evaluate((el) => { const s = getComputedStyle(el); return { bg: s.backgroundColor, color: s.color, border: s.borderTopColor, font: s.fontFamily, size: s.fontSize, weight: s.fontWeight, line: s.lineHeight, underline: s.textDecorationLine }; });
    expect(css).toMatchObject(scheme === 'light'
      ? { bg: 'rgb(255, 255, 255)', color: 'rgb(31, 31, 31)', border: 'rgb(116, 119, 117)' }
      : { bg: 'rgb(19, 19, 20)', color: 'rgb(227, 227, 227)', border: 'rgb(142, 145, 143)' });
    expect(css).toMatchObject({ size: '14px', weight: '500', line: '20px', underline: 'none' });
    expect(css.font).toContain('Google Sans');
    expect(await page.evaluate(async () => (await document.fonts.load("500 14px 'Google Sans'")).length)).toBe(1); // bundled, not fetched from Google
    const box = (await button.boundingBox())!, submit = (await page.getByRole('button', { name: 'Sign in' }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeCloseTo(submit.width, 0);
    await page.getByRole('button', { name: 'Create an account' }).click();
    await expect(button).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await button.click();
    await expect(page.getByRole('heading', { name: 'provider' })).toBeVisible();
    expect(calls).toContain('GET /auth/oidc/login?redirect=%2Fflags');
    await context.close();
  });
}

test('small phone, French: with the organization SSO button too, nothing sticks out of the card', async ({ browser }) => {
  for (const width of [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, locale: 'fr-FR' });
    const page = await context.newPage();
    await mockApi(page, { orgSso: true });
    await page.goto('/login?sso=no_account&provider=google');
    await expect(page.getByRole('link', { name: 'Continuer avec Google' })).toBeVisible();
    const card = (await page.locator('st-auth-card .card').boundingBox())!;
    for (const item of await page.locator('st-auth-card a, st-auth-card button, st-auth-card p').all()) {
      const box = (await item.boundingBox())!;
      expect(box.x + box.width, await item.innerText()).toBeLessThanOrEqual(card.x + card.width);
    }
    await context.close();
  }
});

test('another provider keeps the generic SSO button, on the sign-in form only', async ({ page }) => {
  await mockApi(page, { provider: null });
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'Sign in with SSO' })).toBeVisible();
  await expect(google(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await expect(page.getByRole('link', { name: 'Sign in with SSO' })).toHaveCount(0);
});

test('sign-ups closed: the button stays, and the refusals say what to do', async ({ page }) => {
  await mockApi(page, { signupAllowed: false });
  await page.goto('/login?sso=no_account&provider=google');
  await expect(page.getByRole('alert')).toContainText('sign-ups are closed');
  await expect(page.getByRole('alert')).toContainText('link Google from');
  await expect(google(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create an account' })).toHaveCount(0);
  await page.goto('/login?sso=email_not_hosted&provider=google');
  await expect(page.getByRole('alert')).toContainText('no account was created');
  await page.goto('/login?sso=account_exists&provider=google');
  await expect(page.getByRole('alert')).toContainText('then link your Google account');
});

test('account page: a password account links Google, and a failure to start is said', async ({ page }) => {
  const o: Fake = { user: { id: 'u', email: 'a@b.test', name: 'A', hasPassword: true }, linkStatus: 500 };
  const calls = await mockApi(page, o);
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Google account' })).toBeVisible();
  const link = page.getByRole('button', { name: 'Link my Google account' });
  await link.click();
  await expect(page.getByText('Could not reach Google to link your account. Try again.')).toBeVisible();
  o.linkStatus = 200;
  await link.click();
  await expect(page.getByRole('heading', { name: 'provider' })).toBeVisible();
  expect(calls.filter((c) => c === 'POST /me/oidc/link')).toHaveLength(2);
  o.user = { ...o.user, oidcLinked: true, oidcProvider: 'google' };
  await page.goto('/account?sso=linked&provider=google');
  await expect(page.getByText('Your Google account is linked to this account.')).toBeVisible();
  await expect(page.getByText('Linked', { exact: true })).toBeVisible();
});
