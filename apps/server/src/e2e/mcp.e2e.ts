// Hosted MCP server: private key only, off by default, allow-list, writes behind the project switch + write scope, audited.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string };
let readKey: string;
let writeKey: { id: string; secret: string };

before(async () => {
  h = await start();
  A = await signup(h.base, 'mcp');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'mcp-site' })).json;
  readKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-read', scopes: ['read'] })).json.secret;
  writeKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-write', scopes: ['read', 'write'] })).json;
  await h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id) VALUES ($1, $2, $3, 'signup_completed', now(), 'person_1')`, [uuid7(), project.id, A.orgId]);
});
after(() => h?.close());

let id = 0;
const rpc = (key: string, method: string, params?: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
  .req('POST', '/mcp', { jsonrpc: '2.0', id: ++id, method, params });
const tools = async (key: string) => ((await rpc(key, 'tools/list')).json.result.tools as { name: string }[]).map((t) => t.name);
const call = async (key: string, name: string, args: unknown = {}) => (await rpc(key, 'tools/call', { name, arguments: args })).json.result as { isError?: boolean; content: { text: string }[] };
const settings = (body: unknown) => A.client.req('PUT', `/api/v1/projects/${project.id}/mcp`, body);

test('disabled by default, and dashboard sessions are refused', async () => {
  const r = await rpc(readKey, 'tools/list');
  assert.equal(r.status, 403);
  assert.match(r.json.message, /MCP is disabled/);
  assert.equal((await A.client.req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 403);
  assert.equal((await new Client(h.base).req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.equal((await new Client(h.base).req('GET', '/mcp')).status, 405);
});

test('settings: viewers read, admins write, tool names are validated', async () => {
  const s = await A.client.req('GET', `/api/v1/projects/${project.id}/mcp`);
  assert.equal(s.json.mcpEnabled, false);
  assert.match(s.json.url, /\/mcp$/);
  assert.ok(s.json.catalog.some((t: { name: string; write: boolean }) => t.name === 'toggle_flag' && t.write));
  assert.equal((await settings({ mcpTools: ['drop_database'] })).status, 400);
  assert.equal((await new Client(h.base, { authorization: `Bearer ${writeKey.secret}` }).req('PUT', `/api/v1/projects/${project.id}/mcp`, { mcpEnabled: true })).status, 403, 'keys never reach admin routes');
  assert.equal((await settings({ mcpEnabled: true })).status, 200);
});

test('read tools: listed, callable, aggregates only; write tools neither listed nor callable', async () => {
  const names = await tools(readKey);
  assert.ok(names.includes('list_events') && names.includes('install_check'));
  assert.ok(!names.includes('toggle_flag'));

  const ev = await call(readKey, 'list_events');
  assert.ok(!ev.isError, ev.content[0].text);
  assert.deepEqual(JSON.parse(ev.content[0].text).map((e: { name: string }) => e.name), ['signup_completed']);
  assert.ok(!ev.content[0].text.includes('person_1'));

  const denied = await call(readKey, 'toggle_flag', { flagId: '00000000-0000-0000-0000-000000000000' });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /not found/);
});

test('writes: project switch + write-scoped key, audited with the key as actor', async () => {
  const flag = (await A.client.req('POST', `/api/v1/projects/${project.id}/flags`, { key: 'mcp-beta', environment: 'dev' })).json;
  assert.ok(!(await tools(writeKey.secret)).includes('toggle_flag'), 'mcpWrite still off');
  assert.equal((await settings({ mcpWrite: true, mcpTools: ['list_flags', 'toggle_flag'] })).status, 200);
  assert.ok(!(await tools(readKey)).includes('toggle_flag'), 'read key');
  assert.deepEqual(await tools(writeKey.secret), ['list_flags', 'toggle_flag']);

  const r = await call(writeKey.secret, 'toggle_flag', { flagId: flag.id, active: true });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(JSON.parse(r.content[0].text).active, true);
  const { rows } = await h.owner.query(`SELECT actor FROM audit_log WHERE organization_id = $1 AND action = 'flag.toggle' AND target = $2`, [A.orgId, flag.id]);
  assert.deepEqual(rows.map((x) => x.actor), [`api_key:${writeKey.id}`]);
});

// ---- cohorts, dashboards, annotations, issue status, resources and prompts ----

const MAIL = 'jane.doe@example.com';
const resource = async (key: string, uri: string) => (await rpc(key, 'resources/read', { uri })).json;

test('cohorts, dashboards and annotations: names, sizes and titles only, no person data nor query parameters', async () => {
  assert.equal((await settings({ mcpTools: ['list_cohorts', 'list_dashboards', 'list_annotations', 'create_annotation', 'set_issue_status', 'list_events'] })).status, 200);
  const api = (method: string, path: string, body?: unknown) => A.client.req(method, `/api/v1/projects/${project.id}${path}`, body);
  const cohort = await api('POST', '/cohorts', { name: 'Beta testers', kind: 'static', distinctIds: [MAIL, 'person_2'] });
  assert.equal(cohort.status, 201, cohort.text);
  const dash = await api('POST', '/dashboards', { name: 'Growth', widgets: [{ title: 'Signups', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup_completed' }], filters: { properties: [{ key: 'email', op: 'eq', value: MAIL }] } } }] });
  assert.equal(dash.status, 201, dash.text);
  assert.equal((await api('POST', '/annotations', { ts: new Date().toISOString(), text: `Launch, ask ${MAIL}` })).status, 201);

  const c = JSON.parse((await call(readKey, 'list_cohorts')).content[0].text);
  assert.deepEqual(c.map((x: { name: string; kind: string; memberCount: number }) => [x.name, x.kind, x.memberCount]), [['Beta testers', 'static', 2]]);
  assert.ok(!('definition' in c[0]));
  const d = JSON.parse((await call(readKey, 'list_dashboards')).content[0].text);
  assert.deepEqual(d[0].widgets.map((w: { title: string; type: string }) => [w.title, w.type]), [['Signups', 'trends']]);
  assert.ok(!('params' in d[0].widgets[0]));
  const a = (await call(readKey, 'list_annotations')).content[0].text;
  assert.match(a, /Launch/);
  for (const out of [JSON.stringify(c), JSON.stringify(d), a]) assert.ok(!out.includes(MAIL) && !out.includes('person_2'), out);
});

test('write tools: an annotation and an issue status change go through the services and are audited under the key', async () => {
  const issue = (await h.owner.query(`INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen, count, last_version) VALUES ($1, $2, 'fp-mcp', 'TypeError in checkout', now(), now(), 3, '1.2.0') RETURNING id`, [project.id, A.orgId])).rows[0].id;
  assert.equal((await settings({ mcpWrite: true })).status, 200);
  assert.ok(!(await tools(readKey)).includes('set_issue_status'), 'read key');

  const s = await call(writeKey.secret, 'set_issue_status', { issueId: issue, status: 'resolved' });
  assert.ok(!s.isError, s.content[0].text);
  assert.equal(JSON.parse(s.content[0].text).status, 'resolved');
  const { rows: st } = await h.owner.query(`SELECT status, resolved_version FROM issues WHERE id = $1`, [issue]);
  assert.deepEqual(st[0], { status: 'resolved', resolved_version: '1.2.0' });
  assert.equal((await call(writeKey.secret, 'set_issue_status', { issueId: '00000000-0000-4000-8000-000000000000', status: 'ignored' })).isError, true, 'unknown issue');
  assert.equal((await call(writeKey.secret, 'set_issue_status', { issueId: issue, status: 'deleted' })).isError, true, 'invalid status');

  const n = await call(writeKey.secret, 'create_annotation', { text: 'Release 1.3.0' });
  assert.ok(!n.isError, n.content[0].text);
  const { rows } = await h.owner.query(`SELECT action, actor FROM audit_log WHERE organization_id = $1 AND action IN ('issue.status', 'annotation.create') AND actor LIKE 'api_key:%' ORDER BY action`, [A.orgId]);
  assert.deepEqual(rows, [{ action: 'annotation.create', actor: `api_key:${writeKey.id}` }, { action: 'issue.status', actor: `api_key:${writeKey.id}` }]);
  assert.equal((await call(writeKey.secret, 'create_annotation', { text: '' })).isError, true, 'empty text');
  assert.equal((await call(writeKey.secret, 'create_annotation', { text: 'x'.repeat(501) })).isError, true, 'text one over the limit');
  assert.equal((await call(writeKey.secret, 'create_annotation', { text: 'x'.repeat(500) })).isError ?? false, false, 'text at the limit');
});

test('resources: the guide lists this key\'s tools only, the event catalog needs the analytics scope, and nothing personal is in it', async () => {
  assert.equal((await settings({ mcpTools: ['list_events', 'list_flags'] })).status, 200);
  const list = (await rpc(readKey, 'resources/list')).json.result.resources.map((r: { uri: string }) => r.uri);
  assert.deepEqual(list, ['sheeptrack://guide', 'sheeptrack://events']);
  const guide = (await resource(readKey, 'sheeptrack://guide')).result.contents[0].text as string;
  assert.match(guide, /`list_events`/);
  assert.ok(!guide.includes('toggle_flag') && !guide.includes('query_funnel'), 'tools this key lacks are not advertised');
  const events = (await resource(readKey, 'sheeptrack://events')).result.contents[0].text as string;
  assert.deepEqual(JSON.parse(events).map((e: { name: string }) => e.name), ['signup_completed']);
  assert.ok(!events.includes('person_1'));

  assert.equal((await settings({ mcpTools: ['list_flags'] })).status, 200);
  assert.deepEqual((await rpc(readKey, 'resources/list')).json.result.resources.map((r: { uri: string }) => r.uri), ['sheeptrack://guide'], 'list_events not ticked: the event catalog is not offered either');
  assert.ok((await resource(readKey, 'sheeptrack://events')).error);
  assert.equal((await settings({ mcpTools: ['list_events', 'list_flags'] })).status, 200);
  const flagsOnly = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'flags', scopes: ['flags:read'] })).json.secret;
  assert.deepEqual((await rpc(flagsOnly, 'resources/list')).json.result.resources.map((r: { uri: string }) => r.uri), ['sheeptrack://guide']);
  assert.ok((await resource(flagsOnly, 'sheeptrack://events')).error, 'events resource refused without analytics scope');
  const flagsGuide = (await resource(flagsOnly, 'sheeptrack://guide')).result.contents[0].text as string;
  assert.ok(flagsGuide.includes('list_flags') && !flagsGuide.includes('list_events'));
});

test('prompts: offered only when the tools they use are allowed, arguments reach the text', async () => {
  assert.equal((await settings({ mcpTools: ['list_events', 'query_funnel', 'list_errors', 'get_project_overview'] })).status, 200);
  const names = (await rpc(readKey, 'prompts/list')).json.result.prompts.map((p: { name: string }) => p.name).sort();
  assert.deepEqual(names, ['investigate_errors', 'review_funnel', 'weekly_digest']);
  const f = (await rpc(readKey, 'prompts/get', { name: 'review_funnel', arguments: { steps: 'visit,signup', lastDays: '14' } })).json.result.messages[0].content.text as string;
  assert.match(f, /steps: visit,signup/);
  assert.match(f, /last 14 days/);
  const noSteps = (await rpc(readKey, 'prompts/get', { name: 'review_funnel', arguments: {} })).json;
  assert.match(noSteps.result?.messages[0].content.text ?? JSON.stringify(noSteps), /none given: call list_events/, 'the steps can be left empty, as their description says');
  const w = (await rpc(readKey, 'prompts/get', { name: 'weekly_digest' })).json.result.messages[0].content.text as string;
  assert.match(w, /weekly digest/);
  assert.equal((await settings({ mcpTools: ['list_events'] })).status, 200);
  assert.equal((await rpc(readKey, 'prompts/list')).json.error?.code, -32601, 'no prompt registered: the server does not offer prompts at all');
});

test('trends: value statistics need enough events, refuse identifier properties, redact event names', async () => {
  assert.equal((await settings({ mcpEnabled: true, mcpTools: ['query_trends', 'list_events'] })).status, 200);
  const put = (name: string, props: object) => h.owner.query(`INSERT INTO events (id, project_id, organization_id, name, ts, distinct_id, props) VALUES ($1, $2, $3, $4, now(), $5, $6)`, [uuid7(), project.id, A.orgId, name, 'person_x', JSON.stringify(props)]);
  for (let i = 1; i <= 5; i++) await put('purchase', { amount: i * 10, user_id: 1000 + i });
  for (let i = 1; i <= 4; i++) await put('refund', { amount: 7 * i });
  await put('refund', { amount: 'n/a' }); // an event of the name without a numeric amount does not count as a data point
  await put('viewed jane@example.com', {});

  const key = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'trends', scopes: ['read'] })).json.secret as string;
  const q = async (series: object[], extra: object = {}) => call(key, 'query_trends', { interval: 'day', series, ...extra });
  const exact = JSON.parse((await q([{ event: 'purchase', math: 'max', property: 'amount' }])).content[0].text);
  assert.equal(exact.series[0].total, 50, 'five events: the figure is given');
  assert.equal(exact.note, undefined);

  const few = JSON.parse((await q([{ event: 'refund', math: 'max', property: 'amount' }, { event: 'refund' }], { compare: true })).content[0].text);
  assert.equal(few.series[0].total, null, 'four numeric events: withheld');
  assert.ok(few.series[0].data.every((v: unknown) => v === null));
  assert.equal(few.series[1].total, 5, 'the plain count of the same event is untouched');
  assert.match(few.note, /fewer than 5 events/);
  assert.equal(few.previous.series[0].total, null);

  for (const p of ['user_id', 'userId', 'email']) {
    const r = await q([{ event: 'purchase', math: 'min', property: p }]);
    assert.equal(r.isError, true, p);
    assert.match(r.content[0].text, /identifier/);
  }
  const f = await q([{ event: 'purchase', math: 'sum', property: 'amount' }, { event: 'purchase' }], { formula: 'A/B' });
  assert.equal(f.isError, true);
  assert.match(f.content[0].text, /formula/);
  const plain = await q([{ event: 'purchase' }, { event: 'purchase', math: 'unique' }], { formula: 'A/B' });
  assert.ok(!plain.isError, 'formulas still work on counts');

  const names = JSON.parse((await call(key, 'list_events', { lastDays: 1 })).content[0].text).map((n: { name: string }) => n.name);
  assert.ok(names.includes('viewed [email]') && !names.some((n: string) => n.includes('jane@')), names.join(','));
});

test('rate limit: one token per JSON-RPC message, a batch cannot go round it', async () => {
  const key = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'rate', scopes: ['read'] })).json.secret as string;
  const post = (body: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' }).req('POST', '/mcp', body);
  const msg = (n: number) => ({ jsonrpc: '2.0', id: n, method: 'tools/list' });
  const batch = (n: number) => Array.from({ length: n }, (_, i) => msg(i + 1));
  const tooBig = await post(batch(21));
  assert.equal(tooBig.status, 400, 'more messages than the bucket can ever hold');
  assert.match(tooBig.json.message, /at most 20/);
  const drained = await post(batch(20)); // the whole bucket in one request
  assert.notEqual(drained.status, 429);
  const next = await post(msg(99));
  assert.equal(next.status, 429, 'the bucket is empty: the next call waits');
  assert.ok(Number(next.headers.get('retry-after')) >= 1);
  await new Promise((r) => setTimeout(r, 1500)); // 5 tokens per second: about 7 back
  assert.notEqual((await post(batch(6))).status, 429, 'six tokens are there');
  assert.equal((await post(batch(6))).status, 429, 'a second batch of six does not fit');
});

// ---- creation tools: dashboards, funnel widgets, cohorts, development flags ----

test('create tools: allow-list, write switch and scopes gate them; agent widgets and cohorts cannot filter on a person; every creation is audited', async () => {
  const CREATE = ['create_dashboard', 'add_dashboard_widget', 'create_cohort', 'create_flag'];
  const dashKey = (await A.client.req('POST', `/api/v1/projects/${project.id}/api-keys`, { name: 'agent-dash', scopes: ['read', 'dashboards:write'] })).json.secret;
  assert.equal((await settings({ mcpWrite: false, mcpTools: ['list_dashboards', 'list_cohorts', 'list_flags', ...CREATE] })).status, 200);
  for (const n of CREATE) assert.ok(!(await tools(writeKey.secret)).includes(n), `${n}: write switch off`);
  assert.equal((await settings({ mcpWrite: true })).status, 200);
  for (const n of CREATE) assert.ok(!(await tools(readKey)).includes(n), `${n}: read-only key`);
  assert.deepEqual((await tools(dashKey)).filter((n) => CREATE.includes(n)), ['create_dashboard', 'add_dashboard_widget'], 'an area write scope opens that area only');
  assert.ok((await tools(writeKey.secret)).includes('create_flag'));
  assert.equal((await settings({ mcpTools: ['list_dashboards'] })).status, 200);
  assert.ok(!(await tools(writeKey.secret)).includes('create_dashboard'), 'not ticked, not served');
  const r0 = await call(writeKey.secret, 'create_dashboard', { name: 'x' });
  assert.ok(!r0 || r0.isError, 'an unticked tool cannot be called');
  assert.equal((await settings({ mcpTools: ['list_dashboards', 'list_cohorts', 'list_flags', ...CREATE] })).status, 200);

  // dashboard with a trend and a funnel, then one more widget
  const trends = { type: 'trends', title: 'Sign-ups', interval: 'day', series: [{ event: 'signup_completed', math: 'unique' }] };
  const funnel = { type: 'funnel', title: 'Activation', steps: [{ event: 'signup_completed' }, { event: 'first_project' }], order: 'strict' };
  const made = await call(dashKey, 'create_dashboard', { name: 'Agent board', widgets: [trends, funnel] });
  assert.ok(!made.isError, made.content[0].text);
  const board = JSON.parse(made.content[0].text);
  assert.deepEqual(board.widgets.map((w: { type: string }) => w.type), ['trends', 'funnel']);
  const added = await call(dashKey, 'add_dashboard_widget', { dashboardId: board.id, widget: { type: 'retention', title: 'Return', startEvent: 'signup_completed', returnEvent: 'login', period: 'week' } });
  assert.ok(!added.isError, added.content[0].text);
  // two additions at once: the row lock keeps both
  await Promise.all([1, 2].map((n) => call(dashKey, 'add_dashboard_widget', { dashboardId: board.id, widget: { ...trends, title: `Parallel ${n}` } })));
  const saved = (await A.client.req('GET', `/api/v1/projects/${project.id}/dashboards/${board.id}`)).json;
  assert.deepEqual(saved.widgets.map((w: { title: string }) => w.title).sort(), ['Activation', 'Parallel 1', 'Parallel 2', 'Return', 'Sign-ups']);
  assert.deepEqual(saved.widgets.find((w: { title: string }) => w.title === 'Sign-ups').params.series, [{ id: 'A', event: 'signup_completed', math: 'unique' }]);

  // what an agent may not save
  const sneaky = await call(dashKey, 'create_dashboard', { name: 'Spy', widgets: [{ ...trends, filters: { properties: [{ key: 'email', op: 'eq', value: MAIL }] } }] });
  assert.ok(sneaky.isError, 'property filter refused');
  const sneaky2 = await call(dashKey, 'add_dashboard_widget', { dashboardId: board.id, widget: { type: 'correlation', title: 'x' } });
  assert.ok(sneaky2.isError, 'other analyses refused');
  const foreign = await call(dashKey, 'add_dashboard_widget', { dashboardId: uuid7(), widget: trends });
  assert.ok(foreign.isError && /not found/i.test(foreign.content[0].text), foreign.content[0].text);
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM dashboards WHERE project_id = $1 AND name = 'Spy'`, [project.id])).rows[0].n, 0);

  // cohort from event rules; a person rule is refused
  const cohort = await call(writeKey.secret, 'create_cohort', { name: 'Signed up', match: 'all', rules: [{ event: 'signup_completed', days: 30 }] });
  assert.ok(!cohort.isError, cohort.content[0].text);
  const c = JSON.parse(cohort.content[0].text);
  assert.deepEqual([c.name, c.kind, c.memberCount], ['Signed up', 'dynamic', 1]);
  const personRule = await call(writeKey.secret, 'create_cohort', { name: 'Jane', match: 'all', rules: [{ type: 'person', key: 'email', op: 'eq', value: MAIL }] });
  assert.ok(personRule.isError, 'person rule refused');

  // development flag; the same key again is refused
  const flag = await call(writeKey.secret, 'create_flag', { key: 'agent-beta', rolloutPercent: 20 });
  assert.ok(!flag.isError, flag.content[0].text);
  assert.deepEqual((({ environment, active, rolloutPercent }) => ({ environment, active, rolloutPercent }))(JSON.parse(flag.content[0].text)), { environment: 'dev', active: false, rolloutPercent: 20 });
  const again = await call(writeKey.secret, 'create_flag', { key: 'agent-beta' });
  assert.ok(again.isError, 'duplicate key refused');
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM feature_flags WHERE project_id = $1 AND key = 'agent-beta'`, [project.id])).rows[0].n, 1);
  assert.equal((await call(writeKey.secret, 'create_flag', { key: 'bad key' })).isError, true);

  const { rows } = await h.owner.query(`SELECT action, actor FROM audit_log WHERE organization_id = $1 AND action IN ('dashboard.create', 'dashboard.widget.add', 'cohort.create', 'flag.create') AND actor LIKE 'api_key:%' ORDER BY ts`, [A.orgId]);
  assert.deepEqual(rows.map((x) => x.action), ['dashboard.create', 'dashboard.widget.add', 'dashboard.widget.add', 'dashboard.widget.add', 'cohort.create', 'flag.create']);
});
