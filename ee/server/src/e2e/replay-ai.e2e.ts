// AI session summaries against the real stack. The Anthropic API is replaced by a local HTTP server (fake-anthropic.ts) behind the
// real SDK client: what it records is exactly what would leave the instance. No real model call, no real key.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, dropConsent, grantModules, signup, start, uuid7, type Harness } from '@sheeptrack/server/e2e/harness.js';
import { randomToken, sha256 } from '@sheeptrack/server/core/crypto.js';
import { AnthropicRunner, SUMMARY_MODEL, type AiRunner } from '../replay-ai/anthropic-runner.js';
import { apiError, FakeAnthropic, okMessage } from '../replay-ai/fake-anthropic.js';
import type { SummaryOutput } from '../replay-ai/summary.js';

const run = randomUUID().slice(0, 8);
const OPERATOR_EMAIL = `ai-op-${run}@e2e.test`;
const PASSWORD = 'correct horse battery';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let C: Awaited<ReturnType<typeof signup>>; // without the module
let operator: Client;
let fake: FakeAnthropic;
let svc: { runner: AiRunner | null };
let p: { id: string; publicKey: string };
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const sdk = () => new Client(h.base);
const t0 = Date.now() - 120_000;
const url = (sid: string, project = p) => `/api/v1/projects/${project.id}/sessions/${sid}/ai-summary`;

const OUT: SummaryOutput = {
  summary: 'The visitor tries to pay; the payment is refused.', intent: 'Buy', outcome: 'failure', frictions: [{ t: 6000, text: 'Payment refused' }],
  reproSteps: ['Open the orders page', 'Click Pay'], segments: [{ startMs: 0, endMs: 5000, tone: 'neutral', label: 'Orders' }, { startMs: 5000, endMs: 999_999, tone: 'bad', label: 'Payment' }],
};
const realRunner = () => new AnthropicRunner({ apiKey: 'sk-ant-e2e-placeholder', baseURL: fake.url, maxRetries: 0, timeoutMs: 5000 });

/** Personal data put in the session; none of it may reach the provider. */
const SECRETS = [
  'jane.doe@example.com', 'jane', 'hunter2', '4111 1111 1111 1111', '4111111111111111', '+33612345678', '3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab',
  '987654321', 'SPRING-ALICE', 'tok_live_9f8e7d6c5b4a', 'Alice Martin', '42 rue des Lilas', 'customer_42', 'plan_secret_value', 'user-77812',
];

async function session(project = p, opts: { replay?: boolean } = {}): Promise<string> {
  const sid = `ses_${randomUUID()}`;
  const ev = (event: string, dt: number, props: object = {}) => ({ id: uuid7(), event, ts: new Date(t0 + dt).toISOString(), distinct_id: 'jane.doe@example.com', session_id: sid, props });
  const r = await sdk().req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: '', batch: [
    ev('$pageview', 0, { url: 'https://shop.test/u/jane.doe@example.com/orders/987654321?coupon=SPRING-ALICE#tok_live_9f8e7d6c5b4a', title: 'Alice Martin — orders' }),
    ev('$autocapture', 2000, { selector: 'input#email', tag: 'input', value: 'jane.doe@example.com' }),
    ev('$autocapture', 3000, { selector: 'input[type=password]', tag: 'input', value: 'hunter2' }),
    ev('$autocapture', 4000, { selector: 'input#card', tag: 'input', value: '4111 1111 1111 1111' }),
    ev('$autocapture', 5000, { selector: 'button#user-77812', tag: 'button', text: 'Pay as Alice Martin' }),
    ev('$network', 6000, { method: 'POST', url: 'https://shop.test/api/customers/3f2b8c1e-1d2a-4c3b-9a8b-0123456789ab/pay?token=tok_live_9f8e7d6c5b4a', status: 402 }),
    ev('$error', 7000, { type: 'TypeError', message: 'card 4111111111111111 of jane.doe@example.com (customer_42) declined', fingerprint: `fp-${sid}` }),
    ev('checkout_failed', 8000, { email: 'jane.doe@example.com', phone: '+33612345678', plan: 'plan_secret_value', address: '42 rue des Lilas' }),
  ] });
  assert.ok(r.status < 300, r.text);
  if (opts.replay !== false) {
    const payload = { distinct_id: 'jane.doe@example.com', consent: { categories: { replay: true } }, first_ts: t0, last_ts: t0 + 20_000, events: [{ type: 4 }] };
    const c = await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${project.publicKey}&seq=0`, gzipSync(Buffer.from(JSON.stringify(payload))), { 'content-type': 'text/plain' });
    assert.equal(c.status, 202, c.text);
  }
  return sid;
}

async function member(org: typeof A, role: 'viewer' | 'member'): Promise<Client> {
  const inv = await org.client.req('POST', `/api/v1/organizations/${org.orgId}/invitations`, { email: `ai-${role}-${randomUUID()}@e2e.test`, role });
  assert.equal(inv.status, 201, inv.text);
  const token = randomToken();
  await q('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);
  const c = new Client(h.base);
  assert.equal((await c.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' })).status, 200);
  return c;
}

const used = async (orgId: string) => Number((await q(`SELECT value FROM org_usage WHERE organization_id = $1 AND metric = 'ai_summaries' AND period = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')`, [orgId])).rows[0]?.value ?? 0);
const stored = async (sid: string) => (await q('SELECT * FROM replay_ai_summaries WHERE session_id = $1', [sid])).rows;
const setCap = async (n: number) => {
  const r = await operator.req('PATCH', '/api/v1/operator/ai-summaries', { summariesPerMonth: n });
  assert.equal(r.status, 200, r.text);
  return r.json;
};

before(async () => {
  // The config is already loaded by the static imports above: add the operator to it directly.
  const { config } = await import('@sheeptrack/server/config.js');
  config.operatorEmails.push(OPERATOR_EMAIL);
  h = await start();
  A = await signup(h.base, 'ai-a'); B = await signup(h.base, 'ai-b'); C = await signup(h.base, 'ai-c');
  await grantModules(h, (orgId, key) => !(orgId === C.orgId && key === 'ai_replay'));
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: PASSWORD, organizationName: `ai-op-${run}` })).status, 201);
  await q('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]);
  p = (await A.client.req('POST', '/api/v1/projects', { name: `ai-${run}` })).json;
  await dropConsent(h, p.id); // new projects start with a default consent banner, which would refuse replay
  fake = await new FakeAnthropic().start();
  fake.reply = { status: 200, body: okMessage(OUT) };
  const { ReplayAiService } = await import('../replay-ai/replay-ai.service.js');
  svc = h.app.get(ReplayAiService) as unknown as { runner: AiRunner | null };
});
after(async () => {
  if (operator) await operator.req('PATCH', '/api/v1/operator/ai-summaries', { summariesPerMonth: 500 }).catch(() => undefined);
  await fake?.stop();
  await h?.close();
});

test('the module is listed as implemented and the edition ships its code', async () => {
  const m = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(m.json.info.ai_replay.implemented, true);
  assert.equal(m.json.modules.ai_replay, true);
});

test('no key on the instance: GET and POST answer not_configured with the usage, nothing is sent; unknown sessions stay 404', async () => {
  svc.runner = null;
  const sid = await session();
  const before = fake.requests.length;
  const g = await A.client.req('GET', url(sid));
  assert.equal(g.status, 200, g.text);
  assert.equal(g.json.status, 'not_configured');
  assert.deepEqual(Object.keys(g.json.usage).sort(), ['cap', 'period', 'resetsAt', 'used']);
  const r = await A.client.req('POST', url(sid), { lang: 'fr' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'not_configured');
  assert.equal(fake.requests.length, before, 'no call without a key');
  assert.equal(await used(A.orgId), 0, 'nothing counted');
  assert.equal((await A.client.req('GET', url('ses_nope'))).status, 404, 'unknown session: 404 before not_configured');
  assert.equal((await A.client.req('POST', url('ses_nope'), {})).status, 404);
  const o = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/ai-summaries`);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.configured, false);
});

test('generate in French, read back, regenerate in English: one request each, no personal data in what leaves the instance', async () => {
  svc.runner = realRunner();
  const sid = await session();
  assert.equal((await A.client.req('GET', url(sid))).json.status, 'none');
  assert.equal((await A.client.req('POST', url(sid), { lang: 'de' })).status, 400, 'lang is fr or en');
  const usedBefore = await used(A.orgId);
  const before = fake.requests.length;

  const r = await A.client.req('POST', url(sid), { lang: 'fr' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'ready');
  assert.equal(r.json.summary.outcome, 'failure');
  assert.equal(r.json.summary.lang, 'fr');
  assert.equal(r.json.summary.model, SUMMARY_MODEL);
  assert.deepEqual(r.json.summary.segments.at(-1), { startMs: 5000, endMs: 20_000, tone: 'bad', label: 'Payment' }, 'clamped to the replay duration');
  assert.deepEqual(r.json.usage.used, usedBefore + 1);
  assert.equal(fake.requests.length, before + 1, 'one model call');

  const req = fake.requests.at(-1)!;
  assert.equal(req.url, '/v1/messages');
  assert.equal(req.body.model, SUMMARY_MODEL);
  assert.match(req.body.messages[0].content, /French/);
  const sent = JSON.stringify(JSON.parse(req.raw)).toLowerCase();
  for (const s of SECRETS) assert.ok(!sent.includes(s.toLowerCase()), `"${s}" reached the provider`);
  assert.match(req.body.messages[0].content, /REQUEST FAILED POST shop\.test\/api\/:param\/:param\/pay -> 402/, 'the shape of the session does');
  assert.match(req.body.messages[0].content, /event "checkout_failed"/);

  const g = await A.client.req('GET', url(sid));
  assert.equal(g.json.summary.summary, OUT.summary);
  const row = (await stored(sid))[0];
  assert.equal(row.organization_id, A.orgId);
  assert.equal(row.lang, 'fr');
  assert.equal(row.input_tokens, 1800);

  const en = await A.client.req('POST', url(sid), { lang: 'en' });
  assert.equal(en.json.summary.lang, 'en');
  assert.match(fake.requests.at(-1)!.body.messages[0].content, /English/);
  assert.equal((await stored(sid)).length, 1, 'regenerating replaces the row');
  assert.equal(await used(A.orgId), usedBefore + 2, 'each generation counts');
});

test('tenancy and roles: another organization gets 404 and spends nothing; a viewer reads but cannot generate; C has no module (402)', async () => {
  svc.runner = realRunner();
  const sid = await session();
  assert.equal((await A.client.req('POST', url(sid), {})).status, 200);
  const before = fake.requests.length;
  assert.equal((await B.client.req('GET', url(sid))).status, 404);
  assert.equal((await B.client.req('POST', url(sid), {})).status, 404);
  assert.equal((await B.client.req('GET', `/api/v1/organizations/${A.orgId}/ai-summaries`)).status, 404);
  assert.equal(fake.requests.length, before);
  assert.equal(await used(B.orgId), 0);

  const viewer = await member(A, 'viewer');
  assert.equal((await viewer.req('GET', url(sid))).json.status, 'ready');
  assert.equal((await viewer.req('POST', url(sid), {})).status, 403);
  assert.equal((await viewer.req('GET', `/api/v1/organizations/${A.orgId}/ai-summaries`)).status, 200, 'every member reads the usage');
  const m = await member(A, 'member');
  assert.equal((await m.req('POST', url(sid), { lang: 'en' })).status, 200, 'a member generates');

  const pc = (await C.client.req('POST', '/api/v1/projects', { name: `ai-c-${run}` })).json;
  await dropConsent(h, pc.id);
  const sc = await session(pc);
  for (const [method, path] of [['GET', url(sc, pc)], ['POST', url(sc, pc)], ['GET', `/api/v1/organizations/${C.orgId}/ai-summaries`]] as const) {
    const r = await C.client.req(method, path, method === 'POST' ? {} : undefined);
    assert.equal(r.status, 402, `${method} ${path}: ${r.text}`);
    assert.equal(r.json.error, 'module_required');
  }
});

test('a stored summary stays readable once the key is removed', async () => {
  svc.runner = realRunner();
  const sid = await session();
  assert.equal((await A.client.req('POST', url(sid), {})).status, 200);
  svc.runner = null;
  const g = await A.client.req('GET', url(sid));
  assert.equal(g.json.status, 'ready');
  assert.equal((await A.client.req('POST', url(sid), {})).json.status, 'not_configured', 'but no new run');
});

test('monthly cap: the last allowed summary passes, the next is a 429 ai_summary_limit with Retry-After; 0 refuses all; raising it reopens', async () => {
  svc.runner = realRunner();
  const D = await signup(h.base, 'ai-d');
  await grantModules(h, (orgId, key) => !(orgId === C.orgId && key === 'ai_replay'));
  const pd = (await D.client.req('POST', '/api/v1/projects', { name: `ai-d-${run}` })).json;
  await dropConsent(h, pd.id);
  const [s1, s2] = [await session(pd), await session(pd)];
  try {
    await setCap(1);
    assert.equal((await D.client.req('POST', url(s1, pd), {})).status, 200, 'cap - 1 used: passes');
    const before = fake.requests.length;
    const r = await D.client.req('POST', url(s2, pd), {});
    assert.equal(r.status, 429, r.text);
    assert.equal(r.json.error, 'ai_summary_limit');
    assert.equal(r.json.used, 1);
    assert.equal(r.json.cap, 1);
    assert.ok(Date.parse(r.json.resetsAt) > Date.now());
    const retry = Number(r.headers.get('retry-after'));
    assert.ok(retry > 0 && retry <= 31 * 86_400, `Retry-After ${retry}`);
    assert.equal((await D.client.req('POST', url(s1, pd), {})).status, 429, 'regenerating counts too');
    assert.equal(fake.requests.length, before, 'refused before any model call');
    assert.equal(await used(D.orgId), 1, 'a refusal is not counted');
    const o = (await D.client.req('GET', `/api/v1/organizations/${D.orgId}/ai-summaries`)).json;
    assert.deepEqual([o.used, o.cap, o.configured], [1, 1, true]);

    await setCap(0);
    assert.equal((await D.client.req('POST', url(s2, pd), {})).status, 429, '0 = no summaries');
    await setCap(2);
    assert.equal((await D.client.req('POST', url(s2, pd), {})).status, 200, 'raising the cap reopens');
    assert.equal(await used(D.orgId), 2);
    assert.equal((await D.client.req('GET', url(s1, pd))).json.status, 'ready', 'reading is never capped');
  } finally {
    await setCap(500);
  }
});

test('the provider fails (overloaded, key refused, unreadable answer): 503 ai_unavailable with the reason, nothing stored, nothing counted', async () => {
  svc.runner = realRunner();
  const sid = await session();
  const u = await used(A.orgId);
  for (const [reply, reason] of [
    [apiError(529, 'overloaded_error'), 'unavailable'],
    [apiError(429, 'rate_limit_error'), 'unavailable'],
    [apiError(401, 'authentication_error'), 'key_rejected'],
    [{ status: 200, body: okMessage({ nope: true }) }, 'invalid_output'],
    [{ status: 200, body: okMessage(OUT, { stop_reason: 'max_tokens' }) }, 'invalid_output'],
  ] as const) {
    fake.reply = reply;
    const r = await A.client.req('POST', url(sid), {});
    assert.equal(r.status, 503, `${reason}: ${r.text}`);
    assert.equal(r.json.error, 'ai_unavailable');
    assert.equal(r.json.reason, reason);
  }
  fake.reply = { status: 200, body: okMessage(OUT) };
  assert.equal((await stored(sid)).length, 0);
  assert.equal(await used(A.orgId), u);
  assert.equal((await A.client.req('GET', url(sid))).json.status, 'none');
});

test('concurrent requests for one session share one run and one slot; a session deleted removes its summary', async () => {
  svc.runner = realRunner();
  const sid = await session();
  const u = await used(A.orgId);
  const before = fake.requests.length;
  fake.reply = { status: 200, body: okMessage(OUT), delayMs: 300 };
  try {
    const rs = await Promise.all([1, 2, 3].map(() => A.client.req('POST', url(sid), { lang: 'fr' })));
    for (const r of rs) assert.equal(r.status, 200, r.text);
    assert.equal(fake.requests.length, before + 1, 'one model call for three clicks');
    assert.equal(await used(A.orgId), u + 1, 'counted once');
  } finally {
    fake.reply = { status: 200, body: okMessage(OUT) };
  }
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p.id}/sessions/${sid}`)).status, 204);
  assert.equal((await stored(sid)).length, 0, 'cascade on session deletion');
});

test('operator: only the operator reads and sets the cap (bounds checked, audited); the key is never returned', async () => {
  svc.runner = realRunner();
  for (const c of [A.client, new Client(h.base)]) {
    assert.ok([401, 403].includes((await c.req('GET', '/api/v1/operator/ai-summaries')).status));
    assert.ok([401, 403].includes((await c.req('PATCH', '/api/v1/operator/ai-summaries', { summariesPerMonth: 3 })).status));
  }
  const g = await operator.req('GET', '/api/v1/operator/ai-summaries');
  assert.equal(g.status, 200, g.text);
  assert.equal(g.json.configured, true);
  assert.equal(g.json.model, SUMMARY_MODEL);
  assert.ok(g.json.usedThisMonth >= 1 && g.json.organizationsThisMonth >= 1);
  assert.ok(!JSON.stringify(g.json).includes('sk-ant'), 'no key in the answer');
  for (const bad of [-1, 1_000_001, 1.5, '5', null]) {
    assert.equal((await operator.req('PATCH', '/api/v1/operator/ai-summaries', { summariesPerMonth: bad })).status, 400, `summariesPerMonth=${String(bad)}`);
  }
  try {
    assert.equal((await setCap(0)).summariesPerMonth, 0);
    assert.equal((await setCap(1_000_000)).summariesPerMonth, 1_000_000);
    const audit = (await q(`SELECT metadata FROM operator_audit_log WHERE action = 'operator.ai_summaries.settings' ORDER BY ts DESC LIMIT 1`)).rows[0];
    assert.deepEqual(audit.metadata, { summariesPerMonth: 1_000_000, before: 0 });
  } finally {
    await setCap(500);
  }
  svc.runner = null;
  const off = (await operator.req('GET', '/api/v1/operator/ai-summaries')).json;
  assert.deepEqual([off.configured, off.model], [false, null]);
});

test('MCP summarize_session: opt-in, returns the summary without identifiers, says when the instance has no key', async () => {
  svc.runner = realRunner();
  const sid = await session();
  const key = (await A.client.req('POST', `/api/v1/projects/${p.id}/api-keys`, { name: 'agent', scopes: ['read'] })).json.secret;
  const rpc = (method: string, params?: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
    .req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params });
  await A.client.req('PUT', `/api/v1/projects/${p.id}/mcp`, { mcpEnabled: true });
  assert.ok(!(await rpc('tools/list')).json.result.tools.some((t: { name: string }) => t.name === 'summarize_session'), 'off by default');
  const cur = (await A.client.req('GET', `/api/v1/projects/${p.id}/mcp`)).json;
  assert.equal(cur.catalog.find((t: { name: string }) => t.name === 'summarize_session').optIn, true);
  await A.client.req('PUT', `/api/v1/projects/${p.id}/mcp`, { mcpTools: [...cur.mcpTools, 'summarize_session'] });
  assert.ok((await rpc('tools/list')).json.result.tools.some((t: { name: string }) => t.name === 'summarize_session'));

  const r = (await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: sid, lang: 'fr' } })).json.result;
  assert.ok(!r.isError, r.content[0].text);
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.outcome, 'failure');
  assert.equal(out.lang, 'fr');
  assert.ok(!r.content[0].text.toLowerCase().includes('jane'));
  const n = fake.requests.length;
  assert.equal(JSON.parse((await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: sid } })).json.result.content[0].text).outcome, 'failure');
  assert.equal(fake.requests.length, n, 'a stored summary is returned without a new run');

  assert.ok((await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: 'ses_nope' } })).json.result.isError);
  svc.runner = null;
  const other = await session();
  const nc = (await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: other } })).json.result;
  assert.match(nc.content[0].text, /not_configured/);
});
