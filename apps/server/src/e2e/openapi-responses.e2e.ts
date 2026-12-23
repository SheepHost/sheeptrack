// The documented response bodies of the public API against real answers: a seeded project is read and written through an API key,
// and each answer must match the schema the OpenAPI document gives it (types, required fields, no undeclared field, documented status).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

/** Operations of the document that need ee/ (module ai_replay) or an external service this test does not run. */
const NOT_EXERCISED: Record<string, string> = {
  replayAiGet: 'ee/ module: its body schema is declared there and checked to exist, not against a live answer',
  replayAiGenerate: 'ee/ module, needs an AI credential: same as above',
  liveReplayUpdates: 'ee/ module (live_replay): same as above, exercised in ee/server/src/e2e/live-replay.e2e.ts',
  githubCreateIssue: 'needs a GitHub repository (see github.e2e.ts)',
};

type Schema = Record<string, any>;
let spec: any;

/** Small JSON Schema checker for what responses.ts uses. Returns the problems found, with their path. */
export function check(schema: Schema, value: unknown, path = '$', out: string[] = []): string[] {
  if (schema.$ref) {
    const target = spec.components.schemas[schema.$ref.split('/').pop()!];
    if (!target) { out.push(path + ': unknown schema ' + schema.$ref); return out; }
    return check(target, value, path, out);
  }
  if (value === null) { if (!schema.nullable) out.push(path + ': null where the schema does not allow it'); return out; }
  if (schema.allOf) { for (const s of schema.allOf) check(s, value, path, out); return out; }
  if (schema.enum && !schema.enum.includes(value)) out.push(path + ': ' + JSON.stringify(value) + ' is not one of ' + schema.enum.join('|'));
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') out.push(path + ': expected a string, got ' + JSON.stringify(value));
      else if (schema.format === 'date-time' && !(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && !Number.isNaN(Date.parse(value)))) out.push(path + ': not an ISO date-time: ' + value);
      break;
    case 'integer': if (!Number.isInteger(value)) out.push(path + ': expected an integer, got ' + JSON.stringify(value)); break;
    case 'number': if (typeof value !== 'number' || !Number.isFinite(value)) out.push(path + ': expected a number, got ' + JSON.stringify(value)); break;
    case 'boolean': if (typeof value !== 'boolean') out.push(path + ': expected a boolean, got ' + JSON.stringify(value)); break;
    case 'array':
      if (!Array.isArray(value)) out.push(path + ': expected an array');
      else value.forEach((v, i) => check(schema.items ?? {}, v, path + '[' + i + ']', out));
      break;
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) { out.push(path + ': expected an object'); break; }
      const obj = value as Record<string, unknown>;
      for (const k of schema.required ?? []) if (!(k in obj) || obj[k] === undefined) out.push(path + '.' + k + ': missing');
      for (const [k, v] of Object.entries(obj)) {
        if (schema.properties?.[k]) check(schema.properties[k], v, path + '.' + k, out);
        else if (schema.additionalProperties !== true) out.push(path + '.' + k + ': undeclared field');
      }
      break;
    }
  }
  return out;
}

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let project: { id: string; publicKey: string };
let key: Client;
let exportKey: Client;
let flagId = '';
const exercised = new Set<string>();
const problems: string[] = [];
const sdk = () => new Client(h.base, { origin: 'https://shop.example.com' });
/** JSON-RPC call to /mcp with a key. */
const rpc = (c: Client, method: string) => new Client(h.base, { ...c.headers, accept: 'application/json, text/event-stream' }).req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method });
async function enableMcp() {
  assert.equal((await A.client.req('PUT', '/api/v1/projects/' + project.id + '/mcp', { mcpEnabled: true, mcpWrite: true })).status, 200);
}
const sid = uuid7();
const sid2 = uuid7();

function find(id: string) {
  for (const [path, item] of Object.entries<any>(spec.paths)) for (const [method, op] of Object.entries<any>(item)) if (op.operationId === id) return { path, method: method.toUpperCase(), op };
  throw new Error('no operation ' + id);
}

/** Calls an operation by id and records what does not match its documentation. */
async function call(id: string, o: { params?: Record<string, string>; query?: string; body?: unknown; client?: Client; } = {}) {
  const { path, method, op } = find(id);
  let url = path.replace('{projectId}', project.id);
  for (const [k, v] of Object.entries(o.params ?? {})) url = url.replace('{' + k + '}', encodeURIComponent(v));
  assert.ok(!url.includes('{'), id + ': unresolved path ' + url);
  const r = await (o.client ?? key).req(method, url + (o.query ? '?' + o.query : ''), o.body);
  const status = String(r.status);
  const documented = Object.keys(op.responses).filter((c) => c.startsWith('2'));
  if (!documented.includes(status)) problems.push(id + ': answered ' + status + ' but documents ' + documented.join('/') + ' (' + r.text.slice(0, 160) + ')');
  else if (r.status < 300) {
    exercised.add(id);
    const content = op.responses[status]?.content;
    if (status === '204') assert.equal(content, undefined, id);
    else {
      const [ct, media] = Object.entries<any>(content ?? {})[0] ?? [];
      if (!media) problems.push(id + ': ' + status + ' has no documented body');
      else if (ct === 'application/json') {
        for (const p of check(media.schema, r.json)) problems.push(id + ' ' + p);
      }
      else if (ct === 'text/csv' && !r.text.startsWith('distinct_id')) problems.push(id + ': not CSV');
    }
  }
  return r;
}

async function ingest(session: string, names: string[], at = Date.now(), props: Record<string, unknown> = {}) {
  const batch = names.map((event, i) => ({
    id: uuid7(), event, ts: new Date(at + i * 100).toISOString(), distinct_id: 'u1', session_id: session,
    props: event === '$error' ? { message: 'boom', stack: 'at f (app.js:1:1)', url: '/cart', release: '1.0.0', fingerprint: 'fp-' + names.length, ...props } : { url: 'https://shop.example.com/cart?utm_source=news', viewport_w: 1280, ...props },
  }));
  const r = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: new Date().toISOString(), batch });
  assert.equal(r.status, 202, r.text);
}

before(async () => {
  h = await start();
  spec = (await new Client(h.base).req('GET', '/api/v1/openapi.json')).json;
  A = await signup(h.base, 'oar');
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'oar', timezone: 'UTC', allowedOrigins: ['https://shop.example.com'] })).json;
  const mint = async (scopes: string[]) => new Client(h.base, { authorization: 'Bearer ' + (await A.client.req('POST', '/api/v1/projects/' + project.id + '/api-keys', { name: 'k', scopes })).json.secret });
  key = await mint(['read', 'write', 'sourcemaps']);
  exportKey = await mint(['export']);

  // Sessions with events, an error, a replay chunk (consent first) and a page with clicks for the heatmaps.
  await ingest(sid, ['$pageview', '$rageclick', '$error', '$deadclick'], Date.now() - 20_000);
  await ingest(sid, ['$pageview', 'signup', 'purchase'], Date.now() - 10_000);
  await ingest(sid2, ['$pageview', '$autocapture', '$scroll_depth'], Date.now() - 5000, { selector: 'button.buy', x: 500, y: 100, doc_w: 1000, doc_h: 2000, max_pct: 60 });
  const consent = { id: 'c_' + randomUUID(), version: 1, categories: { analytics: true, replay: true } };
  assert.equal((await sdk().req('POST', '/i/v1/consent', { api_key: project.publicKey, consent_id: consent.id, policy_version: 1, choices: { analytics: true, replay: true }, source: 'banner' })).status, 202);
  for (const [seq, events] of [[0, [{ type: 4, timestamp: Date.now() - 29_000 }, { type: 2, timestamp: Date.now() - 28_000 }]], [1, [{ type: 3, timestamp: Date.now() - 5000 }]]] as const) {
    const chunk = gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'u1', consent, first_ts: Date.now() - 30_000, last_ts: Date.now(), events })));
    assert.equal((await sdk().req('POST', '/i/v1/replay/' + sid + '/chunks?key=' + project.publicKey + '&seq=' + seq, chunk, { 'content-type': 'text/plain' })).status, 202);
  }
});
after(() => h?.close());

test('project, flags and their history', async () => {
  await call('projectsList');
  await call('projectsGet');
  await call('projectsSnippet');
  const create = await call('flagsCreate', { body: { key: 'checkout', environment: 'dev', name: 'Checkout', filters: [{ conditions: [], rollout_percent: 100 }], variants: [{ key: 'control', weight: 50 }, { key: 'test', weight: 50 }], payloads: { test: { color: 'red' } } } });
  assert.equal(create.status, 201, create.text);
  const id = create.json.id as string;
  await call('flagsCreate', { body: { key: 'plain', environment: 'dev' } }); // nulls: no variants, no payloads
  await call('flagsGet', { params: { flagId: id } });
  await call('flagsList');
  await call('flagsList', { query: 'environment=dev&limit=1' });
  await call('flagsUpdate', { params: { flagId: id }, body: { description: 'changed', scheduleOn: new Date(Date.now() + 86_400_000).toISOString(), dependsOn: 'plain' } });
  await call('flagsToggle', { params: { flagId: id }, body: { active: true } });
  await call('flagsToggle', { params: { flagId: id }, body: {} });
  await call('flagsRollback', { params: { flagId: id }, body: { version: 1 } });
  await call('flagsHistory', { params: { flagId: id } });
  await call('flagsEvaluate', { params: { flagId: id }, body: { distinctId: 'u1', properties: {} } });
  const tmp = (await call('flagsCreate', { body: { key: 'tmp', environment: 'dev' } })).json.id;
  await call('flagsRemove', { params: { flagId: tmp } });
  flagId = id;
});

test('cohorts, dashboards and annotations', async () => {
  const stat = await call('cohortsCreate', { body: { name: 'vip', kind: 'static', distinctIds: ['u1', 'u2'] } });
  const dyn = await call('cohortsCreate', { body: { name: 'buyers', kind: 'dynamic', definition: { match: 'all', rules: [{ type: 'event', event: 'purchase', days: 30 }] } } });
  assert.equal(dyn.status, 201, dyn.text);
  await call('cohortsList');
  await call('cohortsGet', { params: { id: stat.json.id } });
  await call('cohortsUpdate', { params: { id: stat.json.id }, body: { name: 'vip2' } });
  await call('cohortsRecompute', { params: { id: dyn.json.id } });
  await call('cohortsSetMembers', { params: { id: stat.json.id }, body: { distinctIds: ['u1', 'u3'], csv: 'distinct_id\nu4' } });
  await call('cohortsMembers', { params: { id: stat.json.id }, query: 'limit=2' });
  await call('cohortsCsv', { params: { id: stat.json.id } });
  await call('cohortsCsv', { params: { id: stat.json.id }, client: exportKey });
  await call('cohortsRemove', { params: { id: dyn.json.id } });

  const dash = await call('dashboardsCreate', { body: { name: 'main', widgets: [
    { title: 'Trend', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: '$pageview' }] } },
    { title: 'Funnel', type: 'funnel', params: { steps: [{ event: '$pageview' }, { event: 'purchase' }] } },
  ] } });
  assert.equal(dash.status, 201, dash.text);
  await call('dashboardsList');
  await call('dashboardsGet', { params: { id: dash.json.id } });
  await call('dashboardsUpdate', { params: { id: dash.json.id }, body: { name: 'main2' } });
  const res = await call('dashboardsResults', { params: { id: dash.json.id } });
  assert.ok(res.json.length === 2);
  const bad = await call('dashboardsCreate', { body: { name: 'empty' } });
  await call('dashboardsRemove', { params: { id: bad.json.id } });

  const note = await call('annotationsAdd', { body: { ts: new Date().toISOString(), text: 'deploy' } });
  await call('annotationsList');
  await call('annotationsUpdate', { params: { id: note.json.id }, body: { text: 'deploy 2' } });
  await call('annotationsRemove', { params: { id: note.json.id } });
});

test('experiments: draft, running and stopped (frozen) results', async () => {
  const goal = { kind: 'event', event: 'purchase' };
  const e1 = await call('experimentsCreate', { body: { name: 'exp', flagId, goal, hypothesis: 'more' } });
  assert.equal(e1.status, 201, e1.text);
  await call('experimentsList');
  await call('experimentsEstimate', { body: { flagId, goal } });
  await call('experimentsGet', { params: { id: e1.json.id } });
  await call('experimentsUpdate', { params: { id: e1.json.id }, body: { name: 'exp2' } });
  await call('experimentsResults', { params: { id: e1.json.id } }); // draft: not started
  await call('experimentsStart', { params: { id: e1.json.id } });
  await call('experimentsResults', { params: { id: e1.json.id } }); // running: live
  const stop = await A.client.req('POST', '/api/v1/projects/' + project.id + '/experiments/' + e1.json.id + '/stop', { winner: 'test', ship: false });
  assert.equal(stop.status, 201, stop.text);
  await call('experimentsResults', { params: { id: e1.json.id } }); // stopped: frozen
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${project.id}`, { revenue: { event: 'purchase', amountProperty: 'n', currency: 'EUR' } })).status, 200);
  const paid = await call('experimentsCreate', { body: { name: 'paid', flagId, goal: { kind: 'revenue' } } });
  await call('experimentsStart', { params: { id: paid.json.id } });
  await call('experimentsResults', { params: { id: paid.json.id } }); // revenue goal
  const e2 = await call('experimentsCreate', { body: { name: 'gone', flagId, goal } });
  await call('experimentsRemove', { params: { id: e2.json.id } });
});

test('events and analyses', async () => {
  await call('analyticsList', { query: 'limit=2' });
  await call('analyticsNames');
  await call('analyticsProperties');
  await call('analyticsPropertyValues', { query: 'key=url' });
  const steps = [{ event: '$pageview' }, { event: 'signup' }, { event: 'purchase' }];
  await call('analyticsTrends', { body: { interval: 'day', series: [{ id: 'A', event: '$pageview' }, { id: 'B', event: 'purchase' }], formula: 'B/A', compare: true } });
  await call('analyticsTrends', { body: { interval: 'day', series: [{ id: 'A', event: '$pageview' }], breakdown: { property: 'url' } } });
  await call('analyticsFunnel', { body: { steps, compare: true } });
  await call('analyticsFunnel', { body: { steps, breakdown: { property: 'url' } } });
  await call('analyticsDropped', { body: { steps, step: 3 } });
  await call('analyticsDropErrors', { body: { steps, step: 3 } });
  await call('analyticsRetention', { body: { startEvent: '$pageview', returnEvent: '$pageview', period: 'day' } });
  await call('analyticsPaths', { body: {} });
  await call('analyticsLifecycle', { body: { interval: 'day' } });
  await call('analyticsStickiness', { body: { interval: 'day' } });
  await call('analyticsCorrelation', { body: { steps: steps.slice(0, 2), minUsers: 1 } });
  await call('analyticsAttribution', { body: { conversionEvent: 'purchase', dimension: 'source' } });
  await call('analyticsWeb', { body: {} });
  await call('analyticsRevenue', { body: {} }); // not set up
  const revenue = { event: 'purchase', amountProperty: 'n', currencyProperty: 'currency' };
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${project.id}`, { revenue })).status, 200);
  await call('projectsGet');
  await call('analyticsRevenue', { body: {} });
  await call('analyticsFunnel', { body: { steps, compare: true } });
  await call('analyticsAttribution', { body: { conversionEvent: 'signup', dimension: 'source' } });
});

test('sessions, replay, comments, playlists, issues, share links', async () => {
  await call('replayList');
  await call('replayList', { query: 'limit=1' });
  await call('replayDetail', { params: { sessionId: sid } });
  await call('replayChunks', { params: { sessionId: sid } });
  const chunk = await call('replayChunk', { params: { sessionId: sid, seq: '0' } });
  assert.equal(chunk.status, 200);
  const c = await call('sessionWorkflowAddComment', { params: { sessionId: sid }, body: { offsetMs: 1200, text: 'looks stuck' } });
  await call('sessionWorkflowComments', { params: { sessionId: sid } });
  await call('sessionWorkflowRemoveComment', { params: { sessionId: sid, commentId: c.json.id }, client: A.client }); // a key's comment has no author: only an admin session removes it
  const pl = await call('playlistsCreate', { body: { name: 'angry', kind: 'collection' } });
  await call('playlistsCreate', { body: { name: 'errors', kind: 'filters', filters: { hasError: 'true' } } });
  await call('playlistsAddItem', { params: { id: pl.json.id }, body: { sessionId: sid } });
  await call('playlistsList');
  await call('playlistsList', { query: 'sessionId=' + sid });
  await call('playlistsUpdate', { params: { id: pl.json.id }, body: { name: 'angry 2' } });
  await call('playlistsRemoveItem', { params: { id: pl.json.id, sessionId: sid } });
  await call('playlistsRemove', { params: { id: pl.json.id } });

  const issues = await call('issuesList');
  assert.ok(issues.json.items.length >= 1, 'an issue was created by the $error event');
  const issueId = issues.json.items[0].id;
  await call('issuesDetail', { params: { issueId } });
  await call('githubSuspectCommit', { params: { issueId } }); // the project is not linked to a repository here: { commit: null, reason: 'not_linked' } (the linked case is in github.e2e.ts)
  await call('issuesSetStatus', { params: { issueId }, body: { status: 'resolved' } });

  const link = await call('shareLinksCreate', { body: { targetKind: 'replay', targetId: sid, expiresInDays: 2 } });
  await call('shareLinksList');
  await call('shareLinksRevoke', { params: { linkId: link.json.id } });
});

test('heatmaps, source maps, live feed', async () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await A.client.req('POST', '/api/v1/projects/' + project.id + '/heatmaps/aggregate', { day: today })).status, 200);
  const q = 'urlPattern=/cart&dateFrom=' + today + '&dateTo=' + today;
  await call('heatmapsPages', { query: 'dateFrom=' + today + '&dateTo=' + today });
  await call('heatmapsClicks', { query: q });
  await call('heatmapsClicks', { query: q + '&device=desktop' });
  await call('heatmapsScroll', { query: q });
  await call('heatmapsFrustration', { query: 'dateFrom=' + today });
  const snap = await call('heatmapsSnapshot', { query: 'urlPattern=/cart' });
  assert.equal(snap.status, 200, snap.text);

  const map = JSON.stringify({ version: 3, sources: ['a.js'], mappings: 'AAAA', names: [] });
  const form = new FormData();
  form.set('release', '1.0.' + Date.now());
  form.set('file', new Blob([map]), 'app.js.map');
  const up = await fetch(h.base + '/api/v1/sourcemaps', { method: 'POST', headers: { authorization: (key.headers as any).authorization }, body: form });
  assert.equal(up.status, 201, await up.clone().text());
  for (const p of check(find('sourcemapsUpload').op.responses['201'].content['application/json'].schema, await up.json())) problems.push('sourcemapsUpload ' + p);
  exercised.add('sourcemapsUpload');
  await call('projectSourcemapsReleases');

  const ac = new AbortController();
  const live = await fetch(h.base + '/api/v1/projects/' + project.id + '/live', { headers: { authorization: (key.headers as any).authorization }, signal: ac.signal });
  assert.equal(live.status, 200);
  assert.match(live.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = live.body!.getReader();
  let first = '';
  for (let i = 0; i < 20 && !/data: /.test(first); i++) first += new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /event: event/);
  const data = JSON.parse(first.split('\n').find((l) => l.startsWith('data: '))!.slice(6));
  for (const p of check(spec.components.schemas.Event, data)) problems.push('liveStream event ' + p);
  exercised.add('liveStream');
  ac.abort();
});

test('the checker reports what does not match', () => {
  const flag = spec.components.schemas.Flag;
  const ok = { id: 'a', projectId: 'p', organizationId: 'o', key: 'k', environment: 'dev', name: '', description: '', active: false, filters: [], rolloutPercent: 0, variants: null, payloads: null, serverOnly: false, scheduleOn: null, scheduleOff: null, dependsOn: null, version: 1, updatedBy: null, updatedAt: '2026-12-01T10:00:00.000Z', effectiveActive: false };
  assert.deepEqual(check(flag, ok), []);
  assert.match(check(flag, { ...ok, extra: 1 }).join(), /extra: undeclared field/);
  assert.match(check(flag, { ...ok, version: 1.5 }).join(), /version: expected an integer/);
  assert.match(check(flag, { ...ok, environment: 'qa' }).join(), /not one of/);
  assert.match(check(flag, { ...ok, updatedAt: '2026-12-01' }).join(), /not an ISO date-time/);
  assert.match(check(flag, { ...ok, key: null }).join(), /null where the schema does not allow it/);
  assert.match(check(flag, { ...ok, dependsOn: undefined }).join(), /dependsOn: missing/);
  const { key: _k, ...noKey } = ok;
  assert.match(check(flag, noKey).join(), /key: missing/);
  assert.match(check(spec.components.schemas.Session, { ...ok, viewed: 'yes' }).join(), /undeclared|missing/);
});

test('every success answer of the document has a body schema, and every operation was exercised', () => {
  for (const [path, item] of Object.entries<any>(spec.paths)) for (const [method, op] of Object.entries<any>(item)) {
    for (const [code, r] of Object.entries<any>(op.responses)) if (code.startsWith('2') && code !== '204') assert.ok(r.content, method.toUpperCase() + ' ' + path + ' ' + code + ' has no body schema');
    if (NOT_EXERCISED[op.operationId]) continue;
    assert.ok(exercised.has(op.operationId), op.operationId + ' was not called by this test: add it, or list it in NOT_EXERCISED with the reason');
  }
});

test('the export scope opens the CSV and nothing else', async () => {
  const cohort = (await call('cohortsCreate', { body: { name: 'x', kind: 'static', distinctIds: ['a'] } })).json.id;
  const csv = await exportKey.req('GET', '/api/v1/projects/' + project.id + '/cohorts/' + cohort + '/members.csv');
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes('"a"'));
  assert.equal((await exportKey.req('GET', '/api/v1/projects/' + project.id + '/cohorts/' + cohort + '/members')).status, 403);
  assert.equal((await exportKey.req('GET', '/api/v1/projects/' + project.id + '/cohorts')).status, 403);
  await enableMcp();
  assert.equal((await rpc(exportKey, 'tools/list')).status, 403, 'export is not a read or write scope: /mcp refuses it');
  const other = await call('cohortsCreate', { body: { name: 'y', kind: 'static' } });
  assert.equal((await exportKey.req('GET', '/api/v1/projects/' + project.id + '/cohorts/' + other.json.id + '/members.csv')).status, 200);
  assert.equal(find('cohortsCsv').op['x-required-scopes'].at(-1), 'export');
});

test('sharing and project scopes: each opens its own routes only', async () => {
  const mint = async (scopes: string[]) => new Client(h.base, { authorization: 'Bearer ' + (await A.client.req('POST', '/api/v1/projects/' + project.id + '/api-keys', { name: 's', scopes })).json.secret });
  const base = '/api/v1/projects/' + project.id;
  const share = await mint(['sharing:write']);
  assert.equal((await share.req('GET', base + '/share-links')).status, 403, 'sharing:write does not read');
  const share2 = await mint(['sharing:read', 'sharing:write']);
  assert.equal((await share2.req('GET', base + '/share-links')).status, 200);
  const link = await share2.req('POST', base + '/share-links', { targetKind: 'replay', targetId: sid });
  assert.equal(link.status, 201, link.text);
  assert.equal((await share2.req('DELETE', base + '/share-links/' + link.json.id)).status, 204);
  assert.equal((await share2.req('GET', base + '/flags')).status, 403);
  assert.equal((await share2.req('GET', base)).status, 403);
  await enableMcp();
  const tools = await rpc(share2, 'tools/list');
  assert.equal(tools.status, 200, 'the gate lets a read or write scope in');
  assert.deepEqual(tools.json.result?.tools ?? [], [], 'but no tool belongs to the sharing area');

  const proj = await mint(['project:read']);
  assert.deepEqual((await rpc(proj, 'tools/list')).json.result?.tools ?? [], [], 'project:read opens no MCP tool');
  assert.equal((await proj.req('GET', base)).status, 200);
  assert.equal((await proj.req('GET', '/api/v1/projects')).status, 200);
  assert.equal((await proj.req('GET', base + '/snippet')).status, 200);
  assert.equal((await proj.req('GET', base + '/flags')).status, 403);
  assert.equal((await proj.req('GET', base + '/share-links')).status, 403);
  assert.equal((await proj.req('PATCH', base, { name: 'nope' })).status, 403, 'a key never changes the project');
  const bad = await A.client.req('POST', base + '/api-keys', { name: 'w', scopes: ['project:write'] });
  assert.equal(bad.status, 400, 'project:write does not exist');
});

test('every real answer of this file matched its schema', () => {
  assert.deepEqual(problems, []);
});
