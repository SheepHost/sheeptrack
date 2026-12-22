import { expect, test, type Page, type Route } from '@playwright/test';

/** The contract of the hosted offer from the first project to the signed copy, against a fake API with a little state. The server has its own e2e. */
interface Fake { version: string; draft: boolean; accepted: { id: string; version: string; body: Record<string, unknown> }[]; projects: object[]; enabled: boolean; deadline: string | null; grants: Record<string, unknown>[] }
const fresh = (over: Partial<Fake> = {}): Fake => ({ version: '2027-01', draft: false, accepted: [], projects: [], enabled: true, deadline: null, grants: [], ...over });
const doc = (s: Fake, language: string) => ({ language, version: s.version, date: '2027-01-15', sha256: `${language}-${s.version}`.padEnd(64, '0'), text: `---\nversion: "${s.version}"\ndate: 2027-01-15\n---\n\n# Agreement ${language} ${s.version}\n\n## 1. Parties\n\n**The Provider**: Acme.\n\n| Data | Period |\n|---|---|\n| Events | 395 days |\n` });
const summary = (a: Fake['accepted'][number]) => ({ ...a.body, id: a.id, version: a.version, documentDate: '2027-01-15', textSha256: a.body['sha256'], registrationNumber: a.body['registrationNumber'] ?? null, userName: 'Me', userEmail: 'me@acme.test', userRole: 'owner', organizationName: 'Acme', acceptedAt: '2027-02-01T10:20:30Z' });
const project = { id: 'p-1', name: 'Site', publicKey: 'pk', organizationId: 'org-1', allowedOrigins: [], createdAt: '2026-12-01T10:00:00Z' };

async function mockApi(page: Page, s: Fake, role = 'owner'): Promise<string[]> {
  const errs: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (4|5)\d\d/.test(m.text())) errs.push(m.text().slice(0, 400)); });
  page.on('pageerror', (e) => errs.push((e.stack ?? e.message).slice(0, 1500)));
  const orgs = [{ id: 'org-1', name: 'Acme', role }];
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.replace('/api/v1', ''), method = req.method();
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: status === 204 ? '' : JSON.stringify(body) });
    const last = s.accepted.at(-1), state = s.draft ? 'none' : !last ? 'accept' : last.version === s.version ? 'done' : 'renew';
    if (path === '/me') return reply(200, { user: { id: 'u-1', email: 'me@acme.test', name: 'Me' }, organizations: orgs, currentOrganizationId: 'org-1', tenancyMode: 'multi', isOperator: true });
    if (path === '/organizations') return reply(200, orgs);
    if (path === '/organizations/org-1') return reply(200, { id: 'org-1', name: 'Acme', plan: null, deletionScheduledAt: null });
    if (path === '/projects') return reply(200, s.projects);
    if (path === '/legal/dpa') return s.enabled ? reply(200, { ...doc(s, url.searchParams.get('lang') ?? 'fr'), draft: s.draft }) : reply(404, { message: 'none' });
    if (path === '/legal/subprocessors') return reply(200, { items: [{ name: 'Mailer Inc.', purpose: { fr: 'E-mails', en: 'E-mails' }, location: { fr: 'Irlande', en: 'Ireland' }, transfer: { fr: 'Aucun', en: 'None' }, optional: true, link: 'javascript:alert(1)' }] });
    if (path === '/organizations/org-1/dpa/status') return reply(200, { available: true, state, version: s.version, deadline: state === 'accept' ? s.deadline : null, firstProject: state === 'accept' && !s.projects.length });
    if (path === '/organizations/org-1/dpa') return reply(200, { available: true, problem: s.draft ? 'draft' : null, documents: { fr: doc(s, 'fr'), en: doc(s, 'en') }, acceptances: [...s.accepted].reverse().map(summary), upToDate: state === 'done' });
    if (path === '/organizations/org-1/dpa/acceptances' && method === 'POST') { const id = `a-${s.accepted.length + 1}`; s.accepted.push({ id, version: s.version, body: req.postDataJSON() }); return reply(201, { id, mailedTo: 'me@acme.test' }); }
    const one = s.accepted.find((a) => path === `/organizations/org-1/dpa/acceptances/${a.id}`);
    if (one) return reply(200, { ...summary(one), text: doc({ ...s, version: one.version }, one.body['language'] as string).text });
    if (path.startsWith('/organizations/org-1/dpa/acceptances/')) return reply(404, { message: 'Not Found' });
    if (path === '/organizations/org-1/support-access') {
      if (method === 'POST') s.grants = [{ id: 'g-1', expiresAt: new Date(Date.now() + req.postDataJSON().hours * 3_600_000).toISOString(), revokedAt: null, createdAt: '' }];
      return reply(method === 'POST' ? 201 : 200, method === 'POST' ? s.grants[0] : s.grants);
    }
    if (path === '/organizations/org-1/support-access/g-1') { s.grants = []; return reply(204, null); }
    if (path === '/operator/legal') {
      if (method === 'PATCH') { const b = req.postDataJSON(); if ('dpaEnabled' in b) s.enabled = b.dpaEnabled; if ('deadline' in b) s.deadline = b.deadline; }
      const f = { version: s.version, date: '2027-01-15', sha256: 'x' };
      return reply(200, { multiTenant: true, dpaEnabled: s.enabled, deadline: s.deadline, problem: s.draft ? 'draft' : null, fr: f, en: f, subprocessors: 1 });
    }
    return reply(200, []);
  });
  return errs;
}

test('first project: an owner reads the contract, accepts it, gets the signed copy, then creates the project', async ({ page }) => {
  const s = fresh(), errs = await mockApi(page, s);
  await page.goto('/projects');
  await expect(page.locator('[data-test=contract-first]')).toBeVisible();
  await expect(page.locator('.welcome form')).toHaveCount(0);
  await page.getByRole('link', { name: 'Read and accept the agreement' }).click();
  await expect(page.getByRole('heading', { name: 'Agreement en 2027-01' })).toBeVisible();
  await expect(page.locator('[data-test=contract-banner]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Accept the agreement' }).click();
  await expect(page.getByText('Tick this box to accept the agreement.')).toBeVisible();
  expect(s.accepted).toHaveLength(0);
  await page.getByLabel('Legal name').fill('Acme Ltd');
  await page.getByLabel('Address').fill('1 Main Street');
  await page.getByLabel('Country', { exact: true }).selectOption('IE');
  await page.getByLabel('Name of the person who signs').fill('Ann Smith');
  await page.getByLabel('Position').fill('Director');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Accept the agreement' }).dblclick();
  await expect(page.locator('[data-test=dpa-state]')).toContainText('A copy is on its way to me@acme.test');
  await expect(page.locator('[data-test=dpa-state]')).toBeFocused();
  expect(s.accepted.map((a) => a.body)).toEqual([{ language: 'en', sha256: 'en-2027-01'.padEnd(64, '0'), previousId: null, legalName: 'Acme Ltd', address: '1 Main Street', country: 'IE', signatoryName: 'Ann Smith', signatoryTitle: 'Director', authorized: true }]);

  await page.getByRole('link', { name: /^Signed copy of version 2027-01/ }).click();
  const copy = page.locator('[data-test=signed-copy]');
  for (const text of ['Acme Ltd', 'Ireland', 'Ann Smith, Director', 'February 1, 2027']) await expect(copy).toContainText(text);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Agreement en 2027-01' })).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('link', { name: 'Back to the organization' }).click();
  await expect(page.getByRole('heading', { name: 'Accepted versions' })).toBeVisible();
  await page.goto('/projects');
  await expect(page.locator('.welcome form')).toBeVisible();
  expect(errs).toEqual([]);
});

test('an existing organization gets a banner for its owner and nothing is blocked; a new version keeps the old one in sight', async ({ page }) => {
  const s = fresh({ projects: [project], deadline: '2027-03-01' });
  await mockApi(page, s);
  await page.goto('/alerts');
  const banner = page.locator('[data-test=contract-banner]');
  await expect(banner).toContainText('Announced deadline: March 1, 2027.');
  s.accepted.push({ id: 'a-1', version: '2026-12', body: { language: 'fr', sha256: 'x', legalName: 'Acme Ltd', address: 'x', country: 'IE', signatoryName: 'Ann', signatoryTitle: 'Director' } });
  await page.reload();
  await expect(banner).toContainText('New version of the data processing agreement');
  await banner.getByRole('link', { name: 'Read the agreement' }).click();
  await expect(page.locator('[data-test=dpa-state]')).toContainText('stays bound by version 2026-12 until an owner accepts the new one');
  await expect(page.getByLabel('Legal name')).toHaveValue('Acme Ltd');
  await expect(page.getByRole('link', { name: /exact text of version 2026-12/ })).toHaveAttribute('href', '/api/v1/organizations/org-1/dpa/acceptances/a-1/text');
});

test('an administrator reads without a form and sees no banner', async ({ page }) => {
  await mockApi(page, fresh({ projects: [project] }), 'admin');
  await page.goto('/organization?tab=privacy');
  await expect(page.locator('[data-test=dpa-ask-owner]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept the agreement' })).toHaveCount(0);
  await expect(page.locator('[data-test=contract-banner]')).toHaveCount(0);
  await expect(page.getByText('Only an owner can give or withdraw this access.')).toBeVisible();
});

test('support access: given after a confirmation, shown with its end, withdrawn', async ({ page }) => {
  const s = fresh({ projects: [project] });
  await mockApi(page, s);
  await page.goto('/organization?tab=privacy');
  await page.getByLabel('Duration').selectOption('72');
  await page.getByRole('button', { name: 'Give access' }).click();
  await expect(page.getByRole('dialog')).toContainText('for 3 days');
  expect(s.grants).toHaveLength(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Give access' }).click();
  await expect(page.getByText(/Support has access until/)).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw access' }).click();
  await expect(page.getByText('Support has no access to this organization.')).toBeVisible();
});

test('public pages: a draft is marked, the language is in the address, an unsafe link stays out, and nothing published says so', async ({ page }) => {
  const s = fresh({ draft: true });
  await mockApi(page, s);
  await page.goto('/legal/dpa?lang=fr');
  await expect(page.locator('[data-test=legal-draft]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Agreement fr 2027-01' })).toBeVisible();
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page).toHaveURL(/lang=en/);
  await expect(page.getByRole('heading', { level: 1, name: 'Agreement en 2027-01' })).toBeVisible();
  await page.getByRole('link', { name: 'Sub-processors' }).click();
  await expect(page.getByText('Mailer Inc.')).toBeVisible();
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
  s.enabled = false;
  await page.goto('/legal/dpa');
  await expect(page.getByText('No agreement is published here')).toBeVisible();
  await page.goto('/legal/signed/org-1/unknown');
  await expect(page.getByText('Signed copy not found')).toBeVisible();
});

test('the operator offers the contract, announces a date, then removes it', async ({ page }) => {
  const s = fresh({ enabled: false, projects: [project] });
  await mockApi(page, s);
  await page.goto('/admin/contracts');
  await expect(page.locator('[data-test=contracts-effect]')).toContainText('see no agreement');
  await page.getByRole('switch').click();
  await expect(page.locator('[data-test=contracts-effect]')).toContainText('before its first project');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByLabel('Date', { exact: true }).fill('2027-03-01');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Date shown: March 1, 2027.')).toBeVisible();
  await page.getByLabel('Date', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('No date announced.')).toBeVisible();
  expect([s.enabled, s.deadline]).toEqual([true, null]);
});
