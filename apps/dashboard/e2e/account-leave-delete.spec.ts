import { expect as baseExpect, test, type Page, type Route } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 12_000 });

/** "Leave organization" (Organization > Members) and "Delete my account" (My account) against a fake API with a little state. */
interface Fake {
  orgs: Array<{ id: string; name: string; role: string }>; totp: boolean; hasPassword: boolean; gone: boolean;
  leaveStatus: number; deleteReplies: Array<{ status: number; body: unknown }>; calls: { leave: string[]; deleteBodies: unknown[] };
}
const fresh = (over: Partial<Fake> = {}): Fake => ({
  orgs: [{ id: 'org-1', name: 'Acme', role: 'member' }, { id: 'org-2', name: 'Side project', role: 'owner' }], totp: false, hasPassword: true, gone: false,
  leaveStatus: 204, deleteReplies: [{ status: 204, body: {} }], calls: { leave: [], deleteBodies: [] }, ...over,
});

async function mockApi(page: Page, s: Fake): Promise<string[]> {
  const errs: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text())) errs.push(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => errs.push((e.stack ?? e.message).slice(0, 1500)));
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/api/v1', '');
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: status === 204 ? '' : JSON.stringify(body) });
    if (s.gone && path !== '/auth/config') return reply(401, { message: 'Unauthorized' });
    if (path === '/me') return reply(200, { user: { id: 'u-1', email: 'me@acme.test', name: 'Me', totpEnabled: s.totp, hasPassword: s.hasPassword }, organizations: s.orgs, currentOrganizationId: s.orgs[0]?.id ?? null, tenancyMode: 'multi', isOperator: false });
    if (path === '/me/switch-org') return reply(200, { user: { id: 'u-1', email: 'me@acme.test', totpEnabled: s.totp }, organizations: s.orgs, currentOrganizationId: s.orgs[0]?.id ?? null, tenancyMode: 'multi' });
    if (path === '/organizations' && req.method() === 'POST') { s.orgs = [{ id: 'org-new', name: req.postDataJSON().name, role: 'owner' }]; return reply(201, s.orgs[0]); }
    if (path === '/organizations') return reply(200, s.orgs);
    if (path === '/projects') return s.orgs.length ? reply(200, []) : reply(403, { message: 'Forbidden' }); // no organization: no tenant to list from
    if (path === '/auth/config') return reply(200, { signupAllowed: false, oidcEnabled: false, tenancyMode: 'multi' });
    const leave = /^\/organizations\/([^/]+)\/leave$/.exec(path);
    if (leave && req.method() === 'POST') {
      s.calls.leave.push(leave[1]);
      if (s.leaveStatus === 204) s.orgs = s.orgs.filter((o) => o.id !== leave[1]);
      return reply(s.leaveStatus, { message: 'An organization keeps at least one owner' });
    }
    if (path === '/auth/delete-account') {
      s.calls.deleteBodies.push(req.postDataJSON());
      const r = s.deleteReplies.length > 1 ? s.deleteReplies.shift()! : s.deleteReplies[0];
      if (r.status === 204) s.gone = true;
      return reply(r.status, r.body);
    }
    if (/^\/organizations\/[^/]+$/.test(path)) return reply(200, { id: 'org-1', name: 'Acme', plan: null });
    return reply(200, []);
  });
  return errs;
}

test('a member leaves an organization after confirming, and lands on the one they still belong to', async ({ page }) => {
  const s = fresh();
  const errs = await mockApi(page, s);
  await page.goto('/organization');
  await expect(page.getByRole('heading', { name: 'Leave this organization' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave this organization' }).click();
  await expect(page.getByText('Leave Acme?')).toBeVisible();
  expect(s.calls.leave).toEqual([]); // nothing before the confirmation
  await page.getByRole('dialog').getByRole('button', { name: 'Leave this organization' }).click();
  await expect(page.getByText('You left the organization.')).toBeVisible();
  expect(s.calls.leave).toEqual(['org-1']);
  // The page now shows the organization that is left: leaving it would name it in the confirmation.
  await page.getByRole('button', { name: 'Leave this organization' }).first().click();
  await expect(page.getByText('Leave Side project?')).toBeVisible();
  expect(errs).toEqual([]);
});

test('leaving the only organization leads to the screen that creates one, from any page, and creating it recovers', async ({ page }) => {
  const s = fresh({ orgs: [{ id: 'org-1', name: 'Acme', role: 'member' }] });
  const errs = await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('button', { name: 'Leave this organization' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Leave this organization' }).click();
  const first = page.locator('[data-test=first-org]');
  await expect(first).toBeVisible();
  await page.goto('/overview'); // a reload, a bookmark or the menu: never a page that loads for ever
  await expect(page).toHaveURL(/\/organization/);
  await first.getByLabel('Name').fill('Second start');
  await first.getByRole('button', { name: 'Create organization' }).click();
  await expect(page.getByText('Organization created')).toBeVisible();
  await expect(first).toBeHidden();
  await page.goto('/overview'); // an organization without project: the Welcome screen
  await expect(page).toHaveURL(/\/projects/);
  expect(errs).toEqual([]);
});

test('the last owner is told why leaving is refused, and stays', async ({ page }) => {
  const s = fresh({ leaveStatus: 409, orgs: [{ id: 'org-1', name: 'Acme', role: 'owner' }] });
  const errs = await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('button', { name: 'Leave this organization' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Leave this organization' }).click();
  await expect(page.getByRole('alert')).toContainText('You are the only owner');
  expect(s.calls.leave).toEqual(['org-1']);
  await expect(page.locator('section').getByRole('heading', { name: 'Leave this organization' })).toBeVisible();
  expect(errs).toEqual([]);
});

test('delete my account: wrong password stays on the page, then the last-owner flow, then the account goes', async ({ page }) => {
  const s = fresh({
    totp: true,
    deleteReplies: [
      { status: 401, body: { message: 'Invalid credentials' } },
      { status: 409, body: { code: 'last_owner', organizations: [{ id: 'org-2', name: 'Side project', soleMember: true }, { id: 'org-9', name: 'Shared', soleMember: false }] } },
      { status: 204, body: {} },
    ],
  });
  const errs = await mockApi(page, s);
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Delete my account' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete my account' }).click();
  const submit = page.getByRole('button', { name: 'Delete my account for good' });
  await submit.click(); // empty form: refused by the page, no request
  expect(s.calls.deleteBodies).toEqual([]);

  await page.getByLabel('Your password').fill('wrong password');
  await page.getByLabel('Current code of your authenticator app').fill('123456');
  await submit.click();
  await expect(page.getByText('The password, e-mail address or code is wrong.')).toBeVisible();
  await expect(page).toHaveURL(/\/account/);
  expect(s.calls.deleteBodies[0]).toEqual({ password: 'wrong password', code: '123456' });

  await submit.click();
  await expect(page.getByText('You are the only owner of: Shared.')).toBeVisible();
  const own = page.getByLabel(/Also delete my organization\(s\) Side project/);
  await expect(own).toBeVisible();
  await own.check();
  await submit.click();
  await expect(page).toHaveURL(/\/login/);
  expect(s.calls.deleteBodies[2]).toEqual({ password: 'wrong password', code: '123456', deleteOwnedOrganizations: true });
  expect(errs).toEqual([]);
});

test('delete my account on an SSO-only account asks for the e-mail address', async ({ page }) => {
  const s = fresh({ hasPassword: false });
  const errs = await mockApi(page, s);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page.getByLabel('Your password')).toHaveCount(0);
  await page.getByLabel('Type your e-mail address to confirm').fill('me@acme.test');
  await page.getByRole('button', { name: 'Delete my account for good' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(s.calls.deleteBodies).toEqual([{ email: 'me@acme.test' }]);
  expect(errs).toEqual([]);
});
