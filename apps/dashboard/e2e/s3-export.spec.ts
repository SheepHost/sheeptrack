import { expect, test, type Page, type Route } from '@playwright/test';

/** Organization > S3 export against a fake API (the real server and bucket are covered by the server e2e). */
const me = {
  user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' },
  organizations: [{ id: 'org-1', name: 'Test organization', role: 'owner' }],
  currentOrganizationId: 'org-1',
  tenancyMode: 'single',
};
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {},
};

interface Fake {
  hasModule: boolean; viewHidden: boolean; view: Record<string, unknown>; viewStatus: number; saveStatus: number; saveError: unknown;
  testResults: unknown[]; runningPolls: number; role: string;
  calls: { save: any[]; test: any[]; run: number; remove: number };
}
const fresh = (): Fake => ({
  hasModule: true, viewHidden: false, view: { configured: false }, viewStatus: 200, saveStatus: 200, saveError: null, testResults: [], runningPolls: 0, role: 'owner',
  calls: { save: [], test: [], run: 0, remove: 0 },
});
const configured = (over: Record<string, unknown> = {}) => ({
  configured: true, enabled: true, endpoint: 'https://s3.example.com', region: 'eu-west-3', bucket: 'my-bucket', prefix: 'sheeptrack/', accessKeyHint: 'ABCD',
  includeSessions: false, startDate: '2026-12-01', cursorDate: null, lastRunAt: null, lastSuccessAt: null, lastError: null, running: false, ...over,
});

async function mockApi(page: Page, s: Fake): Promise<void> {
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') return reply(200, { ...me, organizations: [{ ...me.organizations[0], role: s.role }] });
    if (path === '/api/v1/organizations') return reply(200, [{ ...me.organizations[0], role: s.role }]);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/organizations/org-1/modules') return reply(200, { modules: { s3_export: s.hasModule }, info: {}, license: null });
    if (path === '/api/v1/organizations/org-1/billing') return reply(200, { enabled: false, modules: [] });
    if (path === '/api/v1/organizations/org-1/s3-export') {
      if (req.method() === 'GET') {
        if (s.viewStatus !== 200) return reply(s.viewStatus, { message: 'down' });
        if (!s.hasModule && s.viewHidden) return reply(404, { message: 'Not Found' });
        if (s.runningPolls > 0) { s.runningPolls--; return reply(200, { ...s.view, running: true }); }
        return reply(200, s.view);
      }
      if (req.method() === 'PUT') {
        s.calls.save.push(req.postDataJSON());
        if (s.saveStatus !== 200) return reply(s.saveStatus, s.saveError ?? { message: 'no' });
        const b = req.postDataJSON();
        s.view = configured({ endpoint: b.endpoint || null, region: b.region, bucket: b.bucket, prefix: b.prefix, includeSessions: b.includeSessions, enabled: b.enabled, accessKeyHint: (b.accessKeyId || 'KEY0ABCD').slice(-4) });
        return reply(200, s.view);
      }
      if (req.method() === 'DELETE') { s.calls.remove++; s.view = { configured: false }; return reply(200, s.view); }
    }
    if (path.endsWith('/s3-export/test')) { s.calls.test.push(req.postDataJSON()); return reply(200, s.testResults.shift() ?? { ok: true }); }
    if (path.endsWith('/s3-export/run')) {
      s.calls.run++;
      s.runningPolls = 2;
      s.view = { ...(s.view as object), cursorDate: '2026-12-07', lastSuccessAt: '2026-12-08T03:00:00Z' };
      return reply(202, { started: true });
    }
    return reply(200, []);
  });
}

const open = async (page: Page, s: Fake) => {
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'S3 export' }).click();
};
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

test('without the module, a not configured organization sees the premium card and no form', async ({ page }) => {
  const s = fresh(); s.hasModule = false;
  await open(page, s);
  await expect(page.getByRole('region', { name: 'S3 export' })).toContainText('not part of your plan');
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
});

test('full journey: test, save, reload, export now, remove', async ({ page }) => {
  const s = fresh();
  await open(page, s);
  await expect(page.getByTestId('s3-status')).toContainText('Not configured');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled(); // no bucket, no keys yet

  await field(page, 'Bucket').fill('my-bucket');
  await field(page, 'Access key ID').fill('AKIA1234ABCD');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled(); // key without its secret
  await field(page, 'Secret access key').fill('s3cr3t');
  await field(page, 'Endpoint (optional)').fill('https://s3.example.com');
  await field(page, 'Folder in the bucket (optional)').fill('sheeptrack');

  // The test shows a readable reason, then success.
  s.testResults.push({ ok: false, reason: 'access_denied' }, { ok: true });
  await page.getByRole('button', { name: 'Test the connection' }).click();
  await expect(page.getByTestId('s3-test-result')).toContainText('not allowed to write');
  await page.getByRole('button', { name: 'Test the connection' }).click();
  await expect(page.getByTestId('s3-test-result')).toContainText('Connection works');
  expect(s.calls.test).toHaveLength(2);
  expect(s.calls.test[0]).toMatchObject({ bucket: 'my-bucket', accessKeyId: 'AKIA1234ABCD', secretAccessKey: 's3cr3t', prefix: 'sheeptrack' });

  await field(page, 'Days of history to export (optional)').fill('999');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('between 0 and 395')).toBeVisible();
  expect(s.calls.save).toHaveLength(0); // refused before any request
  await field(page, 'Days of history to export (optional)').fill('7');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Export settings saved.')).toBeVisible();
  expect(s.calls.save).toEqual([{ endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'my-bucket', prefix: 'sheeptrack', accessKeyId: 'AKIA1234ABCD',
    secretAccessKey: 's3cr3t', includeSessions: false, enabled: true, backfillDays: 7 }]);
  await expect(page.getByTestId('s3-status')).toContainText('Active');
  await expect(field(page, 'Secret access key')).toHaveValue(''); // never kept in the page
  await expect(page.getByText('Replace the access key ID (…ABCD)')).toBeVisible();

  // After a reload the settings come back without the secret, and saving needs no key.
  await page.reload();
  await page.getByRole('radio', { name: 'S3 export' }).click();
  await expect(field(page, 'Bucket')).toHaveValue('my-bucket');
  await expect(field(page, 'Secret access key')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();
  await field(page, 'Region').fill('');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await field(page, 'Region').fill('eu-west-3');

  // Export now: the status shows "Running" while the server works, then the day reached.
  await page.getByRole('button', { name: 'Export now' }).click();
  await expect(page.getByTestId('s3-status')).toContainText('Running');
  await expect(page.getByTestId('s3-status')).toContainText('Exported up to 2026-12-07', { timeout: 15_000 });
  expect(s.calls.run).toBe(1);

  await page.getByRole('button', { name: 'Remove the export' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove the export' }).click();
  await expect(page.getByTestId('s3-status')).toContainText('Not configured');
  expect(s.calls.remove).toBe(1);
});

test('a failed last export shows its reason; a refused field is shown under the field; no module gives a clear message', async ({ page }) => {
  const s = fresh(); s.view = configured({ lastError: 'invalid_credentials', cursorDate: '2026-12-05' });
  await open(page, s);
  await expect(page.getByTestId('s3-status')).toContainText('Last export failed');
  await expect(page.getByTestId('s3-status')).toContainText('access key or its secret is wrong');
  await expect(page.getByTestId('s3-status')).toContainText('Exported up to 2026-12-05');

  s.saveStatus = 400; s.saveError = { statusCode: 400, reason: 'invalid', field: 'endpoint', message: 'x' };
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'public https address' })).toBeVisible();

  s.saveStatus = 402; s.saveError = { error: 'module_required', module: 's3_export' };
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('not part of your plan')).toBeVisible();

  s.saveStatus = 500;
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Could not save the settings.')).toBeVisible();
});

test('changing the endpoint, region or bucket asks for the keys again; changing it back does not', async ({ page }) => {
  const s = fresh(); s.view = configured();
  await open(page, s);
  const save = page.getByRole('button', { name: 'Save' }), test_ = page.getByRole('button', { name: 'Test the connection' });
  await expect(save).toBeEnabled();
  await expect(page.getByTestId('s3-keys-required')).toHaveCount(0);
  await expect(page.getByText('Replace the access key ID (…ABCD)')).toBeVisible();

  for (const [label, other, original] of [['Endpoint (optional)', 'https://other.example.com', 'https://s3.example.com'], ['Region', 'eu-west-1', 'eu-west-3'], ['Bucket', 'other-bucket', 'my-bucket']]) {
    await field(page, label).fill(other);
    await expect(page.getByTestId('s3-keys-required')).toContainText('enter the access key ID and its secret again');
    await expect(save).toBeDisabled();
    await expect(test_).toBeDisabled();
    await field(page, label).fill(original);
    await expect(page.getByTestId('s3-keys-required')).toHaveCount(0);
    await expect(save).toBeEnabled();
  }

  // Changed bucket with both keys: sent with the keys.
  await field(page, 'Bucket').fill('other-bucket');
  await field(page, 'Access key ID').fill('AKIA9999WXYZ');
  await expect(save).toBeDisabled(); // the secret is still missing
  await field(page, 'Secret access key').fill('n3w-s3cr3t');
  await save.click();
  await expect(page.getByText('Export settings saved.')).toBeVisible();
  expect(s.calls.save).toHaveLength(1);
  expect(s.calls.save[0]).toMatchObject({ bucket: 'other-bucket', accessKeyId: 'AKIA9999WXYZ', secretAccessKey: 'n3w-s3cr3t' });
  await expect(page.getByTestId('s3-keys-required')).toHaveCount(0);

  // The server refusing it shows the message under the key field.
  await field(page, 'Region').fill('eu-west-1');
  await field(page, 'Access key ID').fill('AKIA0000AAAA');
  await field(page, 'Secret access key').fill('x');
  s.saveStatus = 400; s.saveError = { statusCode: 400, reason: 'credentials_required', field: 'accessKeyId', message: 'x' };
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'enter the access key ID and its secret again' })).toBeVisible();
});

test('module lost but settings exist: shown with a warning, writes disabled, removal possible', async ({ page }) => {
  const s = fresh(); s.hasModule = false; s.view = configured({ lastError: 'module_required' });
  await open(page, s);
  await expect(page.getByRole('status').filter({ hasText: 'no longer available' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Test the connection' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Export now' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Remove the export' })).toBeEnabled();
});

test('community edition (routes absent): the premium card, not an error', async ({ page }) => {
  const s = fresh(); s.hasModule = false; s.viewHidden = true;
  await open(page, s);
  await expect(page.getByRole('region', { name: 'S3 export' })).toContainText('not part of your plan');
  await expect(page.getByText('Could not load the export settings.')).toHaveCount(0);
});

test('loading failure shows an error state', async ({ page }) => {
  const s = fresh(); s.viewStatus = 500;
  await open(page, s);
  await expect(page.getByText('Could not load the export settings.')).toBeVisible();
});

test('admin only', async ({ page }) => {
  const s = fresh(); s.role = 'viewer';
  await mockApi(page, s);
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'S3 export' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
});
