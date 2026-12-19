import { expect as baseExpect, test, type Page, type Route } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 12_000 });

/**
 * AI session summaries (module ai_replay) against a fake API: the "AI summary" tab of the session page (generate, read, every refusal),
 * the organization's monthly usage, and Administration > AI summaries. The real server is covered by ee/server/src/e2e/replay-ai.e2e.ts.
 */
const project = {
  id: 'project-1', organizationId: 'org-1', name: 'Test project', publicKey: 'pk_test', allowedOrigins: [], allowedAppIds: [], timezone: 'UTC',
  environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1, replaySampleRate: 1, retentionEventsDays: 30, retentionReplayDays: 7, replayQuotaMonth: null, settings: {},
};
const session = { id: 'S1', distinctId: 'user_1', environment: 'prod', startedAt: '2026-12-17T10:00:00.000Z', endedAt: '2026-12-17T10:00:30.000Z', durationMs: 30_000, entryUrl: '/', platform: 'web', os: null, appVersion: null, country: null, errorCount: 1, hasReplay: true };
const chunk = { seq: 0, kind: 'dom', bytes: 10, firstTs: session.startedAt, lastTs: session.endedAt };
const usage = (used: number, cap = 500) => ({ used, cap, period: '2026-12', resetsAt: '2027-01-01T00:00:00.000Z' });
const summary = (lang: 'fr' | 'en' | null = 'en') => ({
  sessionId: 'S1', summary: 'The visitor fills the cart and the payment is refused twice.', intent: 'Buy two items', outcome: 'failure',
  frictions: [{ t: 12_000, text: 'Payment refused (402)' }], reproSteps: ['Add an item to the cart', 'Pay with a card'],
  segments: [{ startMs: 0, endMs: 10_000, tone: 'neutral', label: 'Browsing the shop' }, { startMs: 10_000, endMs: 30_000, tone: 'bad', label: 'Payment' }],
  model: 'claude-haiku-5-5', lang, createdAt: '2026-12-17T10:05:00.000Z',
});

interface Fake {
  role: 'owner' | 'viewer'; module: boolean; state: Record<string, unknown>; post: { status: number; body: unknown; delay?: number };
  posts: unknown[]; aiCalls: number; admin: { status: number; body: Record<string, unknown> }; patches: unknown[];
}
const fresh = (over: Partial<Fake> = {}): Fake => ({
  role: 'owner', module: true, state: { status: 'none', usage: usage(3) },
  post: { status: 200, body: { status: 'ready', summary: summary('en'), usage: usage(4) } }, posts: [], aiCalls: 0,
  admin: { status: 200, body: { configured: false, model: null, summariesPerMonth: 500, updatedAt: null, period: '2026-12', usedThisMonth: 42, organizationsThisMonth: 3 } }, patches: [],
  ...over,
});

async function mockApi(page: Page, s: Fake): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/v1/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const me = { user: { id: 'user-1', email: 'test@sheeptrack.local', name: 'Test User' }, organizations: [{ id: 'org-1', name: 'Test organization', role: s.role }], currentOrganizationId: 'org-1', tenancyMode: 'single', isOperator: true };
    if (path === '/api/v1/me') return reply(200, me);
    if (path === '/api/v1/organizations') return reply(200, me.organizations);
    if (path === '/api/v1/projects') return reply(200, [project]);
    if (path === '/api/v1/auth/config') return reply(200, {});
    if (path === '/api/v1/organizations/org-1') return reply(200, { id: 'org-1', name: 'Test organization', plan: null });
    if (path === '/api/v1/organizations/org-1/modules') return reply(200, { modules: { ai_replay: s.module }, info: {}, license: null });
    if (path === '/api/v1/organizations/org-1/billing') return reply(200, { enabled: false });
    if (path === '/api/v1/organizations/org-1/usage') return reply(200, { period: '2026-12', usage: { events: 10, replay_sessions: 1, replay_bytes: 0, flag_evaluations: 0, projects: 1 }, limits: {}, daily: [] });
    if (path === '/api/v1/organizations/org-1/ai-summaries') return s.module ? reply(200, { ...usage(7), configured: true }) : reply(402, { error: 'module_required', module: 'ai_replay' });
    if (path.endsWith('/sessions/S1/ai-summary')) {
      s.aiCalls++;
      if (!s.module) return reply(402, { statusCode: 402, error: 'module_required', module: 'ai_replay', message: 'module' });
      if (req.method() === 'GET') return reply(200, s.state);
      s.posts.push(req.postDataJSON());
      if (s.post.delay) await new Promise((r) => setTimeout(r, s.post.delay));
      if (s.post.status === 200) s.state = s.post.body as Record<string, unknown>;
      return reply(s.post.status, s.post.body);
    }
    if (path.endsWith('/sessions/S1')) return reply(200, { session, events: [] });
    if (path.endsWith('/sessions/S1/replay')) return reply(200, [chunk]);
    if (path.endsWith('/replay/0')) return reply(200, []);
    if (path === '/api/v1/operator/ai-summaries') {
      if (req.method() === 'PATCH') {
        const b = req.postDataJSON() as { summariesPerMonth: number };
        s.patches.push(b);
        s.admin.body = { ...s.admin.body, summariesPerMonth: b.summariesPerMonth, updatedAt: '2026-12-17T11:00:00.000Z' };
      }
      return reply(s.admin.status, s.admin.status === 200 ? s.admin.body : { message: 'Cannot GET /api/v1/operator/ai-summaries' });
    }
    if (path.startsWith('/api/v1/operator/')) return reply(200, { items: [], nextBefore: null });
    return reply(200, /\/(comments|session-playlists|cohorts|flags|members|invitations|audit)$/.test(path) ? [] : {});
  });
  return errors;
}

async function openAiTab(page: Page) {
  await page.goto('/sessions/S1');
  await expect(page.locator('iframe.player')).toHaveCount(1);
  await page.getByRole('radio', { name: 'AI summary' }).click();
}

test('generate: the tab offers it, sends the viewer language, shows the summary with its outcome, phases, frictions and the usage', async ({ page }) => {
  const s = fresh({ post: { status: 200, body: { status: 'ready', summary: summary('en'), usage: usage(4) }, delay: 400 } });
  const errors = await mockApi(page, s);
  await openAiTab(page);
  await expect(page.getByText('No summary yet.', { exact: false })).toBeVisible();
  await expect(page.locator('[data-test="ai-usage"]')).toHaveText(/3 of 500 summaries used this month/);
  const gen = page.getByRole('button', { name: 'Generate the summary' });
  await gen.click();
  await gen.click({ force: true }).catch(() => undefined); // a second click while it runs is ignored
  await expect(page.getByText('The visitor fills the cart')).toBeVisible();
  expect(s.posts).toEqual([{ lang: 'en' }]);
  await expect(page.getByText('Goal not reached')).toBeVisible();
  await expect(page.getByRole('button', { name: /Go to 0:10, Payment/ })).toBeVisible();
  await page.getByRole('button', { name: /Go to 0:12, Payment refused/ }).click();
  await expect(page.getByText('Pay with a card')).toBeVisible();
  await expect(page.locator('[data-test="ai-usage"]')).toHaveText(/4 of 500/);
  await expect(page.locator('[data-test="ai-other-lang"]')).toHaveCount(0);
  await page.reload();
  await page.getByRole('radio', { name: 'AI summary' }).click();
  await expect(page.getByText('The visitor fills the cart')).toBeVisible(); // stored: read back, not regenerated
  expect(s.posts.length).toBe(1);
  expect(errors).toEqual([]);
});

test('refusals: the monthly limit (with its reset date, button then disabled), a refused key, a failed run', async ({ page }) => {
  const s = fresh({ state: { status: 'none', usage: usage(499) }, post: { status: 429, body: { statusCode: 429, error: 'ai_summary_limit', message: 'limit', retryAfter: 3600, ...usage(500) } } });
  const errors = await mockApi(page, s);
  await openAiTab(page);
  await page.getByRole('button', { name: 'Generate the summary' }).click();
  await expect(page.getByRole('alert')).toHaveText(/Monthly limit reached \(500 of 500\)\. New summaries from .*2027|Jan/);
  await expect(page.getByRole('button', { name: 'Generate the summary' })).toBeDisabled();

  s.state = { status: 'none', usage: usage(3) };
  s.post = { status: 503, body: { statusCode: 503, error: 'ai_unavailable', reason: 'key_rejected', message: 'x' } };
  await page.reload();
  await page.getByRole('radio', { name: 'AI summary' }).click();
  await page.getByRole('button', { name: 'Generate the summary' }).click();
  await expect(page.getByRole('alert')).toHaveText(/refused this instance's API key.*ANTHROPIC_API_KEY/);

  s.post = { status: 503, body: { statusCode: 503, error: 'ai_unavailable', reason: 'unavailable', message: 'x' } };
  await page.getByRole('button', { name: 'Generate the summary' }).click();
  await expect(page.getByRole('alert')).toHaveText(/could not be generated and was not counted/);
  await expect(page.getByRole('button', { name: 'Generate the summary' })).toBeEnabled();
  expect(errors).toEqual([]);
});

test('no key on the instance: says so and tells the operator what to set, no generate button', async ({ page }) => {
  const s = fresh({ state: { status: 'not_configured', usage: usage(0) } });
  const errors = await mockApi(page, s);
  await openAiTab(page);
  await expect(page.locator('[data-test="ai-not-configured"]')).toContainText('not configured on this instance');
  await expect(page.locator('[data-test="ai-not-configured"]')).toContainText('ANTHROPIC_API_KEY');
  await expect(page.getByRole('button', { name: 'Generate the summary' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a summary in the other language offers to regenerate it in the viewer language; a viewer only reads', async ({ page }) => {
  const s = fresh({ state: { status: 'ready', summary: summary('fr'), usage: usage(3) } });
  await mockApi(page, s);
  await openAiTab(page);
  await expect(page.locator('[data-test="ai-other-lang"]')).toContainText('This summary is in French.');
  await page.getByRole('button', { name: 'Regenerate in English' }).click();
  await expect(page.locator('[data-test="ai-other-lang"]')).toHaveCount(0);
  expect(s.posts).toEqual([{ lang: 'en' }]);

  const v = fresh({ role: 'viewer' });
  const p2 = await page.context().newPage();
  await mockApi(p2, v);
  await openAiTab(p2);
  await expect(p2.getByText('A member of the project can generate one.')).toBeVisible();
  await expect(p2.getByRole('button', { name: 'Generate the summary' })).toHaveCount(0);
});

test('without the module: the tab shows the premium card and the summary is never requested', async ({ page }) => {
  const s = fresh({ module: false });
  const errors = await mockApi(page, s);
  await openAiTab(page);
  await expect(page.getByRole('region', { name: 'Replay AI summaries' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(s.aiCalls).toBe(0);
  expect(errors).toEqual([]);
});

test('organization usage shows the AI summaries of the month', async ({ page }) => {
  await mockApi(page, fresh());
  await page.goto('/organization');
  await page.getByRole('radio', { name: 'Usage' }).click();
  await expect(page.locator('[data-test="usage-ai"]')).toContainText('AI summaries');
  await expect(page.locator('[data-test="usage-ai"]')).toContainText('Limit: 500');
});

test('administration: key status, monthly limit validated and saved, edition without the module', async ({ page }) => {
  const s = fresh();
  const errors = await mockApi(page, s);
  await page.goto('/admin/ai');
  await expect(page.locator('[data-test="ai-key-status"]')).toHaveText('Not set');
  await expect(page.getByText('ANTHROPIC_API_KEY=sk-ant-...')).toBeVisible();
  await expect(page.locator('[data-test="ai-month"]')).toHaveText('42 summaries generated by 3 organizations.');
  const field = page.getByLabel('Summaries per month');
  const save = page.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled(); // nothing changed
  for (const bad of ['1.5', '-1', '1000001', '']) {
    await field.fill(bad);
    await expect(page.getByText('Enter a whole number from 0 to 1,000,000.')).toBeVisible();
    await expect(save).toBeDisabled();
  }
  await field.fill('1 000');
  await save.click();
  await expect(page.getByText('Monthly limit saved')).toBeVisible();
  expect(s.patches).toEqual([{ summariesPerMonth: 1000 }]);
  await expect(field).toHaveValue('1000');

  s.admin = { status: 404, body: {} };
  await page.reload();
  await expect(page.locator('[data-test="ai-absent"]')).toContainText('without the commercial edition');
  expect(errors).toEqual([]);
});
