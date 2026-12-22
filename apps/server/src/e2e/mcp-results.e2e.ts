// MCP dashboard and heatmap results (personal data rule: aggregates only, property values from an allow-list) and the tool backfill migration.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string };
let readKey: string;
const MAIL = 'jane.doe@example.com';

before(async () => {
  h = await start();
  A = await signup(h.base, 'mcpres');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'mcp-results' })).json;
  readKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-read', scopes: ['read'] })).json.secret;
  const ev = (name: string, props: object, who: string) => h.owner.query(
    `INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id, props) VALUES ($1, $2, $3, $4, now() - interval '1 hour', $5, $6::jsonb)`, [uuid7(), project.id, A.orgId, name, who, JSON.stringify(props)]);
  await ev('signup_completed', { browser: 'Chrome', email: MAIL }, 'p1');
  await ev('signup_completed', { browser: 'Chrome', email: 'a@b.test' }, 'p2');
  await ev('signup_completed', { browser: MAIL, email: MAIL }, 'p3');
  await ev('signup_completed', { browser: 'Safari', email: 'c@d.test' }, 'p4');
  // Three days back: reading heatmaps rebuilds today and yesterday from the events, which would replace these rows.
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const agg = (url: string, kind: string, device: string, x: number, y: number, count: number) => h.owner.query(
    `INSERT INTO heatmap_aggregates (project_id, organization_id, url_pattern, day, kind, device, x, y, count) VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)`, [project.id, A.orgId, url, day, kind, device, x, y, count]);
  await agg('/pricing', 'click', 'desktop', 10, 20, 7);
  await agg('/pricing', 'click', 'mobile', 11, 21, 2);
  await agg('/pricing', 'scroll', 'desktop', 50, 0, 4);
  await agg('/u/jane-doe', 'click', 'desktop', 1, 1, 3);
  await agg('/u/john-roe', 'click', 'desktop', 2, 2, 1);
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${project.id}/mcp`, { mcpEnabled: true, mcpTools: ['get_dashboard_results', 'list_heatmap_pages', 'get_heatmap', 'list_dashboards'] })).status, 200);
});
after(() => h?.close());

let id = 0;
const rpc = (key: string, method: string, params?: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
  .req('POST', '/mcp', { jsonrpc: '2.0', id: ++id, method, params });
const call = async (name: string, args: unknown = {}) => (await rpc(readKey, 'tools/call', { name, arguments: args })).json.result as { isError?: boolean; content: { text: string }[] };
const json = async (name: string, args: unknown = {}) => { const r = await call(name, args); assert.ok(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text); };

test('the three tools are listed when ticked, and not for a key without the area scope', async () => {
  const names = ((await rpc(readKey, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name);
  assert.deepEqual(names.sort(), ['get_dashboard_results', 'get_heatmap', 'list_dashboards', 'list_heatmap_pages']);
  const flagsOnly = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'flags', scopes: ['flags:read'] })).json.secret;
  const listed = (await rpc(flagsOnly, 'tools/list')).json;
  assert.deepEqual(listed.result?.tools ?? [], [], JSON.stringify(listed));
  const dashOnly = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'dash', scopes: ['dashboards:read'] })).json.secret;
  assert.deepEqual(((await rpc(dashOnly, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name).sort(), ['get_dashboard_results', 'list_dashboards']);
});

test('get_dashboard_results: plain breakdown values only, other breakdowns and correlation withheld, no query parameter or e-mail in the answer', async () => {
  const trends = (breakdown: object) => ({ type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup_completed' }], breakdown, filters: { lastDays: 7, properties: [{ key: 'email', op: 'eq', value: MAIL }] } } });
  const dash = await A.client.req('POST', `/api/v1/projects/${project.id}/dashboards`, { name: `Board ${MAIL}`, widgets: [
    { title: 'By browser', ...trends({ property: 'browser' }) },
    { title: 'By e-mail', ...trends({ property: 'email' }) },
    { title: 'Plain', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup_completed' }], filters: { lastDays: 7 } } },
    { title: 'Why', type: 'correlation', params: { steps: [{ event: 'signup_completed' }, { event: 'never' }], minUsers: 1, filters: { lastDays: 7 } } },
    { title: 'Web', type: 'web', params: { filters: { lastDays: 7 } } },
  ] });
  assert.equal(dash.status, 201, dash.text);
  const out = await json('get_dashboard_results', { dashboardId: dash.json.id });
  assert.equal(out.name.includes(MAIL), false);
  const [byBrowser, byMail, plain, why, web] = out.widgets;
  assert.deepEqual(byBrowser.result.series.map((s: { breakdown: string; total: number }) => [s.breakdown, s.total]).sort(), [['(other)', 1], ['Chrome', 1]], 'the widget filter on the e-mail applies, the browser value that is an e-mail shows as the placeholder');
  assert.equal(byBrowser.result.replacedGroups, 1, 'the replaced value is counted');
  assert.equal(byMail.result.withheld, true);
  assert.equal(plain.result.series[0].total, 4);
  assert.equal(why.result.withheld, true);
  assert.ok(web.result && !web.result.withheld);
  assert.ok(!JSON.stringify(out).includes(MAIL) && !JSON.stringify(out).includes('a@b.test'));
  assert.equal((await call('get_dashboard_results', { dashboardId: '00000000-0000-4000-8000-000000000000' })).isError, true, 'unknown dashboard');
  assert.equal((await call('get_dashboard_results', { dashboardId: 'nope' })).isError, true, 'not a uuid');
  const empty = await A.client.req('POST', `/api/v1/projects/${project.id}/dashboards`, { name: 'Empty' });
  assert.deepEqual((await json('get_dashboard_results', { dashboardId: empty.json.id })).widgets, []);
});

test('a dashboard of another organization is not reachable', async () => {
  const B = await signup(h.base, 'mcpres-b');
  const pb = (await B.client.req('POST', '/api/v1/projects', { name: 'other' })).json;
  const db = await B.client.req('POST', `/api/v1/projects/${pb.id}/dashboards`, { name: 'Theirs' });
  assert.equal((await call('get_dashboard_results', { dashboardId: db.json.id })).isError, true);
});

test('heatmaps: pages masked and merged, page patterns made of route words only, counts only', async () => {
  const pages = await json('list_heatmap_pages');
  assert.deepEqual(pages.map((p: { urlPattern: string; clicks: number }) => [p.urlPattern, p.clicks]), [['/pricing', 9], ['/:param/:param', 4]]);
  assert.ok(!JSON.stringify(pages).includes('jane'));

  const hm = await json('get_heatmap', { page: '/pricing' });
  assert.equal(hm.totalClicks, 9);
  assert.deepEqual(hm.devices, { desktop: 7, mobile: 2 });
  assert.deepEqual(hm.bins, [{ x: 10, y: 20, count: 7 }, { x: 11, y: 21, count: 2 }]);
  assert.equal(hm.binsTruncated, false);
  assert.equal(hm.scroll.pageViews, 4);
  assert.equal((await json('get_heatmap', { page: '/pricing', device: 'mobile' })).totalClicks, 2);
  assert.equal((await json('get_heatmap', { page: '/pricing', maxBins: 1 })).binsTruncated, true);
  assert.equal((await json('get_heatmap', { page: '/:param/:param' })).totalClicks, 4, 'masked path asked back: both pages, summed');
  assert.equal((await json('get_heatmap', { page: '/settings' })).totalClicks, 0);

  for (const page of ['/u/jane-doe', '/u/j*', '/u/jane*', 'https://x.test/pricing', '/pricing?email=' + MAIL]) assert.equal((await call('get_heatmap', { page })).isError, true, page);
  assert.equal((await call('get_heatmap', { page: '/pricing', maxBins: 201 })).isError, true, 'one over the bin cap');
  assert.equal((await call('get_heatmap', { page: '/pricing', device: 'tv' })).isError, true);
  assert.equal((await call('get_heatmap', { page: '/pricing', dateFrom: '2025-01-01T00:00:00Z', dateTo: '2026-12-31T00:00:00Z' })).isError, true, 'over 400 days');
});

// ---- tool backfill migration ----

test('mcp_tools_backfill: only a list that is still the original default gets the three tools', async () => {
  const sql = readFileSync(new URL('../../prisma/migrations/20261211210000_mcp_tools_backfill/migration.sql', import.meta.url), 'utf8');
  const OLD = ['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check'];
  const NEW = ['list_cohorts', 'list_dashboards', 'list_annotations'];
  const set = (tools: string[]) => h.owner.query('UPDATE projects SET mcp_tools = $2::text[] WHERE id = $1', [project.id, tools]);
  const get = async () => (await h.owner.query('SELECT mcp_tools FROM projects WHERE id = $1', [project.id])).rows[0].mcp_tools as string[];
  const cases: [string, string[], string[]][] = [
    ['original default', OLD, [...OLD, ...NEW]],
    ['original default, other order', [...OLD].reverse(), [...[...OLD].reverse(), ...NEW]],
    ['one tool removed', OLD.slice(1), OLD.slice(1)],
    ['one tool added', [...OLD, 'toggle_flag'], [...OLD, 'toggle_flag']],
    ['one tool swapped', [...OLD.slice(1), 'toggle_flag'], [...OLD.slice(1), 'toggle_flag']],
    ['a duplicate in place of a tool', [...OLD.slice(1), OLD[1]], [...OLD.slice(1), OLD[1]]],
    ['empty (admin unticked everything)', [], []],
    ['already has the new tools', [...OLD, ...NEW], [...OLD, ...NEW]],
    ['one new tool only', [...OLD, 'list_cohorts'], [...OLD, 'list_cohorts']],
  ];
  for (const [label, before_, after_] of cases) {
    await set(before_);
    await h.owner.query(sql);
    assert.deepEqual(await get(), after_, label);
    await h.owner.query(sql); // run again: nothing more changes
    assert.deepEqual(await get(), after_, `${label} (second run)`);
  }
});

// ---- results tools on by default ----

test('mcp_results_tools_default: a new project has the three tools; only a list that is still an earlier default gets them', async () => {
  const sql = readFileSync(new URL('../../prisma/migrations/20261209110800_mcp_results_tools_default/migration.sql', import.meta.url), 'utf8');
  const OLD = ['get_project_overview', 'list_events', 'query_trends', 'query_funnel', 'query_retention', 'query_paths', 'list_errors', 'list_flags', 'get_experiment_results', 'install_check'];
  const MID = ['list_cohorts', 'list_dashboards', 'list_annotations'];
  const NEW = ['get_dashboard_results', 'list_heatmap_pages', 'get_heatmap'];
  const fresh = (await A.client.req('POST', '/api/v1/projects', { name: 'mcp-fresh' })).json;
  const settings = (await A.client.req('GET', `/api/v1/projects/${fresh.id}/mcp`)).json;
  for (const n of NEW) assert.ok(settings.mcpTools.includes(n), `${n} is in a new project's list`);
  assert.equal(settings.mcpEnabled, false, 'the server itself stays off');
  assert.ok(!settings.mcpTools.includes('summarize_session'));

  const set = (tools: string[]) => h.owner.query('UPDATE projects SET mcp_tools = $2::text[] WHERE id = $1', [project.id, tools]);
  const get = async () => (await h.owner.query('SELECT mcp_tools FROM projects WHERE id = $1', [project.id])).rows[0].mcp_tools as string[];
  const sorted = (a: string[]) => [...a].sort();
  const cases: [string, string[], string[]][] = [
    ['10-tool default', OLD, [...OLD, ...MID, ...NEW]],
    ['13-tool default', [...OLD, ...MID], [...OLD, ...MID, ...NEW]],
    ['13-tool default, other order', [...OLD, ...MID].reverse(), [...[...OLD, ...MID].reverse(), ...NEW]],
    ['13 tools, one removed', [...OLD, ...MID].slice(1), [...OLD, ...MID].slice(1)],
    ['13 tools, one swapped', [...OLD, ...MID].slice(1).concat('toggle_flag'), [...OLD, ...MID].slice(1).concat('toggle_flag')],
    ['10 tools, one added', [...OLD, 'toggle_flag'], [...OLD, 'toggle_flag']],
    ['14 tools: default plus one', [...OLD, ...MID, 'summarize_session'], [...OLD, ...MID, 'summarize_session']],
    ['one of the new tools already ticked on a customised list', ['list_events', 'get_heatmap'], ['list_events', 'get_heatmap']],
    ['empty (admin unticked everything)', [], []],
    ['already 16', [...OLD, ...MID, ...NEW], [...OLD, ...MID, ...NEW]],
  ];
  for (const [label, before_, after_] of cases) {
    await set(before_);
    await h.owner.query(sql);
    assert.deepEqual(sorted(await get()), sorted(after_), label);
    await h.owner.query(sql);
    assert.deepEqual(sorted(await get()), sorted(after_), `${label} (second run)`);
  }
});
