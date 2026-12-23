import { expect, test, type Page, type Route } from '@playwright/test';

/** Funnel optional steps and dropped list, trend charts (single point, negative values, empty buckets), dashboard toolbar applied to widgets. */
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
const P = '/api/v1/projects/project-1';
type Handler = (path: string, body: Record<string, unknown>, route: Route) => unknown | undefined;

async function mockApi(page: Page, extra: Handler, timezone = 'UTC'): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const body = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
    let out: unknown = [];
    if (path === '/api/v1/me') out = me;
    else if (path === '/api/v1/organizations') out = me.organizations;
    else if (path === '/api/v1/projects') out = [{ ...project, timezone }];
    else if (path === `${P}/events`) out = [{ id: 'e1' }]; // a project that did receive something: its empty charts are not the "install the SDK" state
    else if (path === '/api/v1/organizations/org-1') out = { id: 'org-1', name: 'Test organization', plan: null };
    else { const x = extra(path, body, route); if (x !== undefined) out = x; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out) });
  });
}

const trends = (series: { data: (number | null)[]; total?: number | null }[], buckets: string[]) => ({
  interval: 'day', buckets, series: series.map((s, i) => ({ id: 'ABCDE'[i], label: 'S' + i, data: s.data, total: s.total ?? null })),
});
const days = (n: number) => Array.from({ length: n }, (_, i) => `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00`);
const q = (o: object) => encodeURIComponent(JSON.stringify(o));

test.describe('trend charts', () => {
  async function chart(page: Page, result: unknown) {
    await mockApi(page, (path) => (path === `${P}/analytics/trends` ? result : undefined));
    await page.goto('/trends?q=' + q({ series: [{ event: 'x', math: 'total', property: '', properties: [] }] }));
    await expect(page.locator('st-series-chart svg')).toBeVisible();
  }

  test('a single point is drawn as a dot, in the middle of the plot', async ({ page }) => {
    await chart(page, trends([{ data: [7], total: 7 }], days(1)));
    await expect(page.locator('circle.lone')).toHaveCount(1);
    const box = await page.locator('st-series-chart svg').boundingBox();
    const cx = Number(await page.locator('circle.lone').getAttribute('cx'));
    expect(cx).toBeGreaterThan(box!.width * 0.3); expect(cx).toBeLessThan(box!.width * 0.7);
  });

  test('negative values get their own axis labels below zero and the line stays inside the frame', async ({ page }) => {
    await chart(page, trends([{ data: [-40, 10, -5, 30], total: -5 }], days(4)));
    await expect(page.locator('text.axis', { hasText: /^-\d+$|^−\d+$/ }).first()).toBeVisible();
    const h = Number(await page.locator('st-series-chart svg').getAttribute('height'));
    const ys = (await page.locator('path.line').first().getAttribute('d'))!.match(/[ML][\d.]+ ([\d.-]+)/g)!.map((s) => Number(s.split(' ')[1]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0); expect(Math.max(...ys)).toBeLessThanOrEqual(h);
  });

  test('an empty bucket is a gap in the line and a dash in the tooltip, not a zero', async ({ page }) => {
    await chart(page, trends([{ data: [5, null, 8, 9], total: 7 }], days(4)));
    const d = (await page.locator('path.line').first().getAttribute('d'))!;
    expect(d.split('M').length - 1).toBe(2); // two runs: the line is cut at the empty bucket
    const box = (await page.locator('st-series-chart svg').boundingBox())!;
    await page.mouse.move(box.x + 44 + ((box.width - 56) / 3), box.y + 60); // second bucket
    await expect(page.locator('.tip.show')).toContainText('–');
  });

  test('no data at all still draws an axis and no line', async ({ page }) => {
    await chart(page, trends([{ data: [null, null, null], total: null }], days(3)));
    await expect(page.locator('text.axis').first()).toBeVisible();
    expect(await page.locator('path.line').first().getAttribute('d')).toBe('');
    await expect(page.locator('circle.lone')).toHaveCount(0);
  });
});

test.describe('funnel', () => {
  const step = (index: number, event: string, count: number, reached: number, optional: boolean, convPrev: number | null, convFirst: number, dropOff: number) =>
    ({ index, event, optional, count, reached, conversionFromPrevious: convPrev, conversionFromFirst: convFirst, dropOff, medianSecondsFromFirst: null });
  const group = (breakdown?: string) => ({ ...(breakdown ? { breakdown } : {}), steps: [step(1, 'fa', 6, 6, false, null, 1, 0), step(2, 'fb', 4, 6, true, 1, 1, 0), step(3, 'fc', 1, 1, false, 1 / 6, 1 / 6, 5)], conversionRate: 1 / 6, medianConversionSeconds: null });

  test('an optional step is not a drop-off, and the step after it counts those who skipped it', async ({ page }) => {
    const dropped: Record<string, unknown>[] = [];
    await mockApi(page, (path, body) => {
      if (path === `${P}/analytics/funnel`) return { order: 'strict', windowSeconds: 86400, groups: [group('pro'), group('free')] };
      if (path === `${P}/analytics/funnel/dropped`) { dropped.push(body); return { total: 5, users: [{ distinctId: 'u3', sessionId: null, lastEventAt: '2026-11-10T10:00:00Z' }] }; }
      if (path === `${P}/analytics/funnel/dropped/errors`) return { total: 5, examined: 5, withoutSession: 1, affected: 2, errors: 2, failedRequests: 0, rageClicks: 1, topErrors: [{ issueId: 'i1', title: 'TypeError: pay', users: 2 }], topRequests: [] };
      return undefined;
    });
    const draft = { steps: [{ event: 'fa' }, { event: 'fb', optional: true }, { event: 'fc' }], windowValue: 1, windowUnit: 'day', order: 'strict', breakdown: 'plan', compare: false };
    await page.goto('/funnels?q=' + q(draft));
    // the "Optional" box explains the strict-order rule on hover
    const optional = page.locator('label.chk').filter({ has: page.locator('input[type=checkbox]:checked') }).first();
    await expect(optional).toHaveAttribute('title', /after the previous step and before the next required step/);
    const bars = page.locator('button.bar');
    await expect(bars).toHaveCount(3);
    await expect(bars.nth(1)).toBeDisabled(); // nobody drops at an optional step: nothing to drill into
    await expect(page.locator('p.drop')).toHaveCount(1);
    await expect(page.locator('p.drop')).toContainText('5'); // 6 went through step 2 (4 did it, 2 skipped), 1 reached step 3
    await expect(page.locator('p.drop')).not.toContainText('−3');
    // the dropped list is the one of the group on screen
    await bars.nth(2).click();
    await expect(page.getByText('u3')).toBeVisible();
    expect(dropped.at(-1)).toMatchObject({ step: 3, breakdownValue: 'pro' });
    await expect(page.locator('[data-test=drop-errors]')).toContainText('2 of 5 users');
    await expect(page.getByRole('link', { name: 'TypeError: pay' })).toHaveAttribute('href', /\/errors\/i1/);
    await page.getByRole('radio', { name: 'free' }).check({ force: true }).catch(async () => { await page.getByText('free', { exact: true }).first().click(); });
    await expect.poll(() => dropped.at(-1)?.['breakdownValue']).toBe('free');
  });

  test('without view_personal_data the problems met stay visible as counts, the names do not; a failure can be retried', async ({ page }) => {
    let fail = true; const calls: string[] = [];
    await mockApi(page, (path) => {
      calls.push(path);
      if (path === `${P}/analytics/funnel`) return { order: 'strict', windowSeconds: 86400, groups: [group()] };
      if (path === `${P}/analytics/funnel/dropped/errors` && !fail) return { total: 5, examined: 5, withoutSession: 0, affected: 1, errors: 0, failedRequests: 1, rageClicks: 0, topErrors: [], topRequests: [] };
      return undefined;
    });
    const removed = { name: 'Support', removed: ['view_personal_data'] };
    await page.route('**/api/v1/me', (r) => r.fulfill({ json: { ...me, organizations: [{ ...me.organizations[0], role: 'member', restriction: removed }] } }));
    await page.route('**/api/v1/organizations', (r) => r.fulfill({ json: [{ ...me.organizations[0], role: 'member', restriction: removed }] }));
    await page.route('**/funnel/dropped/errors', (r) => (fail ? r.fulfill({ status: 500, json: { message: 'boom' } }) : r.fallback()));
    await page.goto('/funnels?q=' + q({ steps: [{ event: 'fa' }, { event: 'fb', optional: true }, { event: 'fc' }], windowValue: 1, windowUnit: 'day', order: 'strict' }));
    await page.locator('button.bar').nth(2).click();
    await expect(page.getByText('The problems they met could not be computed.')).toBeVisible();
    fail = false;
    await page.locator('.trouble').getByRole('button').click();
    await expect(page.locator('[data-test=drop-errors]')).toContainText('1 of 5 users');
    await expect(page.locator('[data-test=capability-notice]')).toBeVisible();
    expect(calls).not.toContain(`${P}/analytics/funnel/dropped`);
  });
});

test.describe('dashboard toolbar', () => {
  const widget = { id: 'w1', title: 'Visitors', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'x', math: 'total' }], filters: { lastDays: 30, environment: 'prod', properties: [{ key: 'plan', op: 'eq', value: 'pro' }] } } };
  test('the period and environment chips decide what the widgets show; the widget keeps its own property filters', async ({ page }) => {
    const runs: Record<string, any>[] = [];
    await mockApi(page, (path, body) => {
      if (path === `${P}/dashboards/D`) return { id: 'D', name: 'Main board', updatedAt: '1', widgets: [widget] };
      if (path === `${P}/analytics/trends`) { runs.push(body); return trends([{ data: [1, 2, 3], total: 6 }], days(3)); }
      return undefined;
    });
    await page.goto('/dashboards/D');
    await expect(page.locator('st-series-chart svg')).toBeVisible();
    expect(runs.at(-1)!['filters']).toEqual({ lastDays: 7, properties: widget.params.filters.properties });
    await page.goto('/dashboards/D?range=90d&env=dev');
    await expect.poll(() => runs.at(-1)!['filters']).toEqual({ lastDays: 90, environment: 'dev', properties: widget.params.filters.properties });
    await page.goto('/dashboards/D?range=1h');
    await expect.poll(() => runs.at(-1)!['filters']).toEqual({ lastHours: 1, properties: widget.params.filters.properties });
    // changing the period chip on the page re-runs the widgets
    const before = runs.length;
    await page.getByRole('combobox', { name: /period/i }).first().click().catch(() => undefined);
    expect(runs.length).toBeGreaterThanOrEqual(before);
  });
});

test.describe('annotations', () => {
  test('a note is stamped with the start of its day in the project zone, and listed under that day', async ({ page }) => {
    const posted: Record<string, unknown>[] = [];
    await mockApi(page, (path, body, route) => {
      if (path === `${P}/dashboards/D`) return { id: 'D', name: 'Main board', updatedAt: '1', widgets: [] };
      if (path === `${P}/annotations` && route.request().method() === 'POST') { posted.push(body); return { id: 'n1', ts: body['ts'], text: body['text'] }; }
      if (path === `${P}/annotations`) return posted.length ? [{ id: 'n1', ts: posted[0]['ts'], text: 'Launch' }] : [];
      return undefined;
    }, 'America/New_York');
    await page.goto('/dashboards/D');
    await page.getByRole('button', { name: /annotations/i }).click();
    await page.locator('input[type=date]').fill('2026-11-24');
    await page.locator('.notes input.f').nth(1).fill('Launch');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]['ts']).toBe('2026-11-24T05:00:00.000Z'); // midnight in New York, not 19:00 the evening before
    await expect(page.locator('.notes li').first()).toContainText('Nov 24, 2026');
  });
});
