import { expect, test, type Page, type Route } from '@playwright/test';

/** Organization > SSO and Settings > Share links against a small stateful fake API (the real server is covered by the server e2e). */
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7,
  replayQuotaMonth: null, settings: {},
};

interface Link { id: string; targetKind: 'replay' | 'project'; targetId: string | null; createdAt: string; expiresAt: string | null; revokedAt: string | null; status: string; mine: boolean }
interface Fake {
  role: string; modules: string[]; txtVisible: boolean; revokeStatus: number; ssoLoadStatus: number; moduleActive: boolean;
  connection: { issuer: string; clientId: string; enabled: boolean; hasSecret: boolean } | null;
  domains: { domain: string; verified: boolean; ssoEnforced: boolean }[];
  links: Link[]; calls: { put: unknown[]; patch: unknown[]; revoked: string[] };
}
const link = (id: string, over: Partial<Link> = {}): Link => ({
  id, targetKind: 'replay', targetId: 'ses_' + id, createdAt: '2026-12-01T10:00:00Z', expiresAt: '2099-01-01T00:00:00Z', revokedAt: null, status: 'active', mine: false, ...over,
});
const fresh = (): Fake => ({
  role: 'owner', modules: ['sso'], txtVisible: false, revokeStatus: 204, ssoLoadStatus: 200, moduleActive: true, connection: null, domains: [],
  links: [link('a', { mine: true }), link('b'), link('c', { targetKind: 'project', targetId: null, mine: true }), link('d', { status: 'expired', expiresAt: '2020-01-01T00:00:00Z' })],
  calls: { put: [], patch: [], revoked: [] },
});
const dns = (d: string) => ({ type: 'TXT', name: '_sheeptrack-verify.' + d, value: 'sheeptrack-verification=tok-' + d });

async function mockApi(page: Page, s: Fake): Promise<void> {
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname, method = req.method();
    const reply = (status: number, body: unknown = {}) => route.fulfill({ status, contentType: status === 204 ? undefined : 'application/json', body: status === 204 ? '' : JSON.stringify(body) });
    const org = { id: 'org-1', name: 'Test organization', role: s.role };
    if (path === '/api/v1/me') return reply(200, { user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' }, organizations: [org], currentOrganizationId: 'org-1', tenancyMode: 'single' });
    if (path === '/api/v1/organizations') return reply(200, [org]);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/organizations/org-1/billing') return reply(200, { enabled: true, status: 'active', plan: null, billingPlan: 'enterprise', modules: s.modules, plans: [] });
    if (path === '/api/v1/organizations/org-1/modules') return reply(200, { modules: Object.fromEntries(['ai_replay', 'extended_replay', 's3_export', 'sso', 'audit_log_advanced'].map((k) => [k, s.modules.includes(k)])), license: null });
    if (path === '/api/v1/billing/catalog') return reply(200, { enabled: true, defaultCurrency: 'eur', currencies: ['eur'], plans: [] });
    if (path === '/api/v1/organizations/org-1/sso' && method === 'GET') {
      if (s.ssoLoadStatus !== 200) return reply(s.ssoLoadStatus, { message: 'boom' });
      return reply(200, {
        moduleActive: s.moduleActive, redirectUri: 'https://app.example.com/api/v1/auth/sso/callback', connection: s.connection,
        domains: s.domains.map((d) => ({ ...d, dnsRecord: d.verified ? null : dns(d.domain) })),
      });
    }
    if (path === '/api/v1/organizations/org-1/sso' && method === 'PUT') {
      const b = req.postDataJSON() as { issuer: string; clientId: string; clientSecret?: string; enabled: boolean };
      s.calls.put.push(b);
      if (b.issuer.startsWith('https://10.')) return reply(400, { message: 'issuer rejected: private address' });
      s.connection = { issuer: b.issuer, clientId: b.clientId, enabled: b.enabled, hasSecret: true };
      return reply(200, s.connection);
    }
    if (path === '/api/v1/organizations/org-1/sso' && method === 'DELETE') { s.connection = null; s.domains.forEach((d) => (d.ssoEnforced = false)); return reply(204); }
    if (path === '/api/v1/organizations/org-1/sso/domains' && method === 'POST') {
      const d = (req.postDataJSON() as { domain: string }).domain;
      if (d === 'taken.com') return reply(409, { message: 'Domain already verified by an organization' });
      if (!s.domains.some((x) => x.domain === d)) s.domains.push({ domain: d, verified: false, ssoEnforced: false });
      return reply(201, { domain: d, verified: false, dnsRecord: dns(d) });
    }
    const dom = /\/sso\/domains\/([^/]+)(\/verify)?$/.exec(path);
    if (dom) {
      const row = s.domains.find((x) => x.domain === dom[1]);
      if (!row) return reply(404, {});
      if (dom[2]) {
        if (!s.txtVisible) return reply(422, { message: 'TXT record not found yet' });
        row.verified = true; return reply(200, { domain: row.domain, verified: true });
      }
      if (method === 'PATCH') {
        const b = req.postDataJSON() as { ssoEnforced: boolean }; s.calls.patch.push(b);
        if (b.ssoEnforced && !s.connection?.enabled) return reply(409, { message: 'Verify the domain and enable the SSO connection first' });
        row.ssoEnforced = b.ssoEnforced; return reply(200, { domain: row.domain, ssoEnforced: b.ssoEnforced });
      }
      if (method === 'DELETE') { s.domains = s.domains.filter((x) => x !== row); return reply(204); }
    }
    if (path === '/api/v1/projects/project-1/share-links' && method === 'GET') return s.role === 'viewer' ? reply(403, {}) : reply(200, s.links);
    const rev = /\/share-links\/([^/]+)$/.exec(path);
    if (rev && method === 'DELETE') {
      if (s.revokeStatus === 204) { s.calls.revoked.push(rev[1]); const l = s.links.find((x) => x.id === rev[1])!; l.status = 'revoked'; l.revokedAt = '2026-12-02T00:00:00Z'; }
      return reply(s.revokeStatus, { message: 'nope' });
    }
    return reply(200, []);
  });
}

const row = (page: Page, domain: string) => page.locator(`[data-test="domain-row"][data-domain="${domain}"]`);

test('SSO: connection, DNS-verified domain, enforcement and removal', async ({ page }) => {
  const s = fresh();
  await mockApi(page, s);
  await page.goto('/organization?tab=sso');
  await expect(page.locator('[data-test="redirect-uri"]')).toHaveText('https://app.example.com/api/v1/auth/sso/callback');
  await expect(page.getByText('No domain yet')).toBeVisible();

  // Connection form: empty, then a non-https issuer, then a rejected private address, then a good one.
  const save = page.getByRole('button', { name: 'Save connection' });
  await save.click();
  await expect(page.getByText('Required').first()).toBeVisible();
  expect(s.calls.put).toEqual([]);
  await page.getByLabel('Issuer URL').fill('http://id.example.com');
  await page.getByLabel('Client ID').fill('client-1');
  await page.getByLabel('Client secret').fill('s3cret');
  await save.click();
  await expect(page.getByText('The issuer must start with https://')).toBeVisible();
  expect(s.calls.put).toEqual([]);
  await page.getByLabel('Issuer URL').fill('https://10.0.0.1');
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'The identity provider address was refused' })).toBeVisible();
  await page.getByLabel('Issuer URL').fill('https://id.example.com');
  await save.click();
  await expect(page.getByText('SSO connection saved')).toBeVisible();
  expect(s.calls.put.at(-1)).toEqual({ issuer: 'https://id.example.com', clientId: 'client-1', clientSecret: 's3cret', enabled: true });
  await expect(page.getByLabel('Client secret')).toHaveValue('');
  // Secret left empty on a later save: not sent, so the server keeps the stored one.
  await save.click();
  await expect.poll(() => s.calls.put.length).toBe(3);
  expect(s.calls.put.at(-1)).toEqual({ issuer: 'https://id.example.com', clientId: 'client-1', enabled: true });

  // Domain: add, see the TXT record, check before DNS is ready, then after.
  await page.getByLabel('Domain', { exact: true }).fill('taken.com');
  await page.getByRole('button', { name: 'Add domain' }).click();
  await expect(page.getByText('Another organization already verified this domain.')).toBeVisible();
  await page.getByLabel('Domain', { exact: true }).fill('Acme.com');
  await page.getByRole('button', { name: 'Add domain' }).click();
  const acme = row(page, 'acme.com');
  await expect(acme).toContainText('Waiting for DNS');
  await expect(acme).toContainText('_sheeptrack-verify.acme.com');
  await expect(acme).toContainText('sheeptrack-verification=tok-acme.com');
  await acme.getByRole('button', { name: 'Check DNS record' }).click();
  await expect(page.getByText('The TXT record is not visible yet.')).toBeVisible();
  await expect(acme).toContainText('Waiting for DNS');
  s.txtVisible = true;
  await acme.getByRole('button', { name: 'Check DNS record' }).click();
  await expect(acme).toContainText('Verified');
  await expect(acme.getByText('_sheeptrack-verify.acme.com')).toHaveCount(0);

  // Enforcement asks first; cancelling changes nothing.
  await acme.getByRole('button', { name: 'Require SSO' }).click();
  await expect(page.getByText('Password login stops for every address @acme.com')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(s.calls.patch).toEqual([]);
  await acme.getByRole('button', { name: 'Require SSO' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Require SSO' }).click();
  await expect(acme).toContainText('SSO required');
  expect(s.calls.patch).toEqual([{ ssoEnforced: true }]);
  await acme.getByRole('button', { name: 'Stop requiring SSO' }).click();
  await expect(acme).not.toContainText('SSO required');

  // Removing the connection switches enforcement off server side; the page shows it.
  await acme.getByRole('button', { name: 'Require SSO' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Require SSO' }).click();
  await expect(acme).toContainText('SSO required');
  await page.getByRole('button', { name: 'Remove SSO' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove SSO' }).click();
  await expect(page.getByText('SSO removed')).toBeVisible();
  await expect(acme).not.toContainText('SSO required');
  await expect(page.getByLabel('Issuer URL')).toHaveValue('');
  await expect(acme.getByRole('button', { name: 'Require SSO' })).toBeDisabled(); // no live connection

  await acme.getByRole('button', { name: 'Remove domain' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove domain' }).click();
  await expect(row(page, 'acme.com')).toHaveCount(0);
});

test('SSO: an admin reads but cannot change; without the module the setup is off; a failed load can be retried', async ({ page }) => {
  const s = fresh(); s.role = 'admin'; s.connection = { issuer: 'https://id.example.com', clientId: 'c', enabled: true, hasSecret: true };
  s.domains = [{ domain: 'acme.com', verified: false, ssoEnforced: false }];
  await mockApi(page, s);
  await page.goto('/organization?tab=sso');
  await expect(page.getByText('Only the owner can change the SSO settings.')).toBeVisible();
  await expect(page.getByLabel('Issuer URL')).toHaveValue('https://id.example.com');
  await expect(page.getByRole('button', { name: 'Save connection' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Remove SSO' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Check DNS record' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add domain' })).toBeDisabled();

  const s2 = fresh(); s2.modules = []; s2.moduleActive = false; s2.connection = { issuer: 'https://id.example.com', clientId: 'c', enabled: true, hasSecret: true };
  s2.domains = [{ domain: 'acme.com', verified: true, ssoEnforced: true }, { domain: 'beta.com', verified: true, ssoEnforced: false }];
  const p2 = await page.context().newPage();
  await mockApi(p2, s2);
  await p2.goto('/organization?tab=sso');
  const banner = p2.locator('[data-test="sso-inactive"]');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('SSO sign-in still works and enforcement stays on');
  await expect(banner).toContainText('cannot be changed until the module is back');
  await expect(p2.getByRole('button', { name: 'Save connection' })).toBeDisabled();
  await expect(p2.getByRole('button', { name: 'Add domain' })).toBeDisabled();
  await expect(p2.getByRole('button', { name: 'Remove SSO' })).toBeEnabled(); // getting out stays possible
  await expect(row(p2, 'acme.com').getByRole('button', { name: 'Stop requiring SSO' })).toBeEnabled(); // so does switching enforcement off
  await expect(row(p2, 'beta.com').getByRole('button', { name: 'Require SSO' })).toBeDisabled(); // switching it on needs the module

  // The module is active: no banner, setup is on.
  const s4 = fresh(); s4.connection = { issuer: 'https://id.example.com', clientId: 'c', enabled: true, hasSecret: true };
  const p4 = await page.context().newPage();
  await mockApi(p4, s4);
  await p4.goto('/organization?tab=sso');
  await expect(p4.getByLabel('Issuer URL')).toHaveValue('https://id.example.com');
  await expect(p4.locator('[data-test="sso-inactive"]')).toHaveCount(0);
  await expect(p4.getByRole('button', { name: 'Save connection' })).toBeEnabled();

  const p3 = await page.context().newPage();
  const s3 = fresh(); s3.ssoLoadStatus = 500;
  await mockApi(p3, s3);
  await p3.goto('/organization?tab=sso');
  await expect(p3.getByText('Could not load the SSO settings.')).toBeVisible();
});

test('SSO: without the commercial edition (404) or the module (402) the screen shows the paid-module state, not a load error', async ({ page }) => {
  for (const status of [404, 402]) {
    const p = await page.context().newPage();
    const s = fresh(); s.ssoLoadStatus = status; s.modules = [];
    await mockApi(p, s);
    await p.goto('/organization?tab=sso');
    const card = p.locator('[data-test="sso-unavailable"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Organization SSO');
    await expect(card).toContainText('is not part of your plan');
    await expect(card.getByRole('link', { name: /plans/i })).toBeVisible();
    await expect(p.getByText('Could not load the SSO settings.')).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Save connection' })).toHaveCount(0);
    await p.close();
  }
  // Another failure stays a retryable load error.
  const p = await page.context().newPage();
  const s = fresh(); s.ssoLoadStatus = 500;
  await mockApi(p, s);
  await p.goto('/organization?tab=sso');
  await expect(p.getByText('Could not load the SSO settings.')).toBeVisible();
  await expect(p.locator('[data-test="sso-unavailable"]')).toHaveCount(0);
});

test('Share links: list, revoke own, others only for admins, rollback on refusal', async ({ page }) => {
  const s = fresh(); s.role = 'member';
  await mockApi(page, s);
  await page.goto('/settings/share');
  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(5); // header + 4 links
  await expect(page.getByText('Whole project', { exact: true })).toBeVisible();
  await expect(page.getByText('Expired', { exact: true })).toBeVisible();
  // A member sees the revoke button on their own active links only (a, c), not on b (someone else's) nor on the expired d.
  await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(2);

  // The server refuses: the row goes back to active and a message says so.
  s.revokeStatus = 403;
  await page.getByRole('button', { name: 'Revoke ses_a' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('The action failed. Try again.')).toBeVisible();
  await expect(page.getByRole('row', { name: /ses_a/ })).toContainText('Active');

  s.revokeStatus = 204;
  await page.getByRole('button', { name: 'Revoke ses_a' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('Link revoked')).toBeVisible();
  await expect(page.getByRole('row', { name: /ses_a/ })).toContainText('Revoked');
  expect(s.calls.revoked).toEqual(['a']);
  await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(1);

  // Already revoked elsewhere (404): the list is reloaded instead of an error.
  s.revokeStatus = 404;
  await page.getByRole('button', { name: /^Revoke/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('This link was already revoked.')).toBeVisible();
});

test('Share links: an admin revokes any active link; empty list; viewer refused', async ({ page }) => {
  const s = fresh(); s.role = 'admin';
  await mockApi(page, s);
  await page.goto('/settings/share');
  await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(3);
  await page.getByRole('button', { name: 'Revoke ses_b' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByRole('row', { name: /ses_b/ })).toContainText('Revoked');

  const e = fresh(); e.links = [];
  const p2 = await page.context().newPage();
  await mockApi(p2, e);
  await p2.goto('/settings/share');
  await expect(p2.getByText('No share link in this project')).toBeVisible();

  const v = fresh(); v.role = 'viewer';
  const p3 = await page.context().newPage();
  await mockApi(p3, v);
  await p3.goto('/settings/share');
  await expect(p3.getByText('Only members of the project can see this.')).toBeVisible();
});
