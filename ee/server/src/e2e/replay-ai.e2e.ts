// AI session summaries against the real stack (the Agent SDK runner is replaced by a fake: no model call in tests),
// the errors ↔ replays links, and the summarize_session MCP tool.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, grantModules, signup, start, uuid7, type Harness } from '@sheeptrack/server/e2e/harness.js';
import type { AiRunner } from '../replay-ai/agent-runner.js';
import type { SummaryOutput } from '../replay-ai/summary.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let p: { id: string; publicKey: string };
const base = () => `/api/v1/projects/${p.id}`;
const sdk = () => new Client(h.base);
const t0 = Date.now() - 60_000;
const ev = (event: string, sid: string, dt: number, props: object = {}) =>
  ({ id: uuid7(), event, ts: new Date(t0 + dt).toISOString(), distinct_id: 'jane@example.com', session_id: sid, props });

const OUT: SummaryOutput = {
  summary: 'Le paiement échoue.', intent: 'Acheter', outcome: 'failure', frictions: [{ t: 5000, text: 'Erreur de paiement' }],
  reproSteps: ['Ouvrir /checkout', 'Cliquer sur Payer'], segments: [{ startMs: 0, endMs: 4000, tone: 'good', label: 'Panier' }, { startMs: 4000, endMs: 999_999, tone: 'bad', label: 'Paiement' }],
};
const prompts: string[] = [];
const fake: AiRunner = { run: async (prompt) => { prompts.push(prompt); return { output: OUT, inputTokens: 1200, outputTokens: 300, costUsd: 0.005 }; } };
let svc: { runner: AiRunner | null };

async function session(withReplay: boolean) {
  const sid = `ses_${randomUUID()}`;
  const r = await sdk().req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: '', batch: [
    ev('$pageview', sid, 0, { url: 'https://shop.test/checkout?email=jane@example.com' }),
    ev('$autocapture', sid, 3000, { selector: 'button.pay', tag: 'button' }),
    ev('$network', sid, 4000, { method: 'POST', url: 'https://shop.test/api/pay', status: 500 }),
    ev('$error', sid, 5000, { type: 'TypeError', message: 'card of jane@example.com is undefined', fingerprint: `fp-${sid}` }),
  ] });
  assert.ok(r.status < 300, r.text);
  if (withReplay) {
    const payload = { distinct_id: 'jane@example.com', consent: { categories: { replay: true } }, first_ts: t0, last_ts: t0 + 20_000, events: [{ type: 4 }] };
    const c = await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${p.publicKey}&seq=0`, gzipSync(Buffer.from(JSON.stringify(payload))), { 'content-type': 'text/plain' });
    assert.equal(c.status, 202, c.text);
  }
  return sid;
}

before(async () => {
  h = await start();
  await grantModules(h);
  A = await signup(h.base, 'ai-a');
  B = await signup(h.base, 'ai-b');
  p = (await A.client.req('POST', '/api/v1/projects', { name: 'ai' })).json;
  const { ReplayAiService } = await import('../replay-ai/replay-ai.service.js');
  svc = h.app.get(ReplayAiService) as unknown as { runner: AiRunner | null };
});
after(() => h?.close());

test('not configured without a credential: GET and POST say so, nothing is spawned', async () => {
  const sid = await session(false);
  svc.runner = null;
  assert.deepEqual((await A.client.req('GET', `${base()}/sessions/${sid}/ai-summary`)).json, { status: 'not_configured' });
  const r = await A.client.req('POST', `${base()}/sessions/${sid}/ai-summary`, {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { status: 'not_configured' });
  assert.equal((await A.client.req('GET', `${base()}/sessions/nope/ai-summary`)).status, 404, 'unknown session: 404 before not_configured');
  assert.equal((await A.client.req('POST', `${base()}/sessions/nope/ai-summary`, {})).status, 404);
});

test('generate, read back, regenerate; no personal data in the prompt; tenant isolation; deleted with the session', async () => {
  svc.runner = fake;
  const sid = await session(true);
  const url = `${base()}/sessions/${sid}/ai-summary`;
  assert.deepEqual((await A.client.req('GET', url)).json, { status: 'none' });
  assert.equal((await A.client.req('POST', url, { lang: 'de' })).status, 400, 'lang validated');

  const r = await A.client.req('POST', url, { lang: 'fr' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.status, 'ready');
  assert.equal(r.json.summary.outcome, 'failure');
  assert.deepEqual(r.json.summary.segments.at(-1), { startMs: 4000, endMs: 20_000, tone: 'bad', label: 'Paiement' }, 'clamped to the replay duration');

  const prompt = prompts.at(-1)!;
  assert.match(prompt, /French/);
  assert.match(prompt, /REQUEST FAILED POST shop\.test\/api\/pay -> 500/);
  assert.match(prompt, /ERROR TypeError\n/, 'no word of the error message, only its type');
  assert.ok(!prompt.includes('card of'), 'message words never reach the model');
  assert.ok(!prompt.includes('jane'), 'distinct id / e-mail sent to the model');
  assert.ok(!prompt.includes('?email'), 'query string sent to the model');

  assert.equal((await A.client.req('GET', url)).json.summary.summary, 'Le paiement échoue.');
  const row = (await h.owner.query('SELECT organization_id, input_tokens, cost_usd FROM replay_ai_summaries WHERE session_id = $1', [sid])).rows[0];
  assert.equal(row.organization_id, A.orgId);
  assert.equal(row.input_tokens, 1200);
  const before = prompts.length;
  assert.equal((await A.client.req('POST', url, { lang: 'en' })).json.status, 'ready', 'regenerated');
  assert.equal(prompts.length, before + 1, 'regeneration calls the runner again');
  assert.match(prompts.at(-1)!, /English/);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM replay_ai_summaries WHERE session_id = $1', [sid])).rows[0].n, 1);

  // another organization cannot read nor spend this project's budget
  assert.equal((await B.client.req('GET', url)).status, 404);
  assert.equal((await B.client.req('POST', url, {})).status, 404);

  assert.equal((await A.client.req('DELETE', `${base()}/sessions/${sid}`)).status, 204);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM replay_ai_summaries WHERE session_id = $1', [sid])).rows[0].n, 0, 'cascade on session deletion');
});

test('rate limit per project: 429 with Retry-After', async () => {
  svc.runner = fake;
  const { config } = await import('@sheeptrack/server/config.js');
  const before = config.replayAi.ratePerHour;
  const q = (await A.client.req('POST', '/api/v1/projects', { name: 'ai-limited' })).json;
  const prev = p;
  p = q;
  config.replayAi.ratePerHour = 2;
  try {
    const sid = await session(false);
    const url = `${base()}/sessions/${sid}/ai-summary`;
    assert.equal((await A.client.req('POST', url, {})).status, 200);
    assert.equal((await A.client.req('POST', url, {})).status, 200);
    const r = await A.client.req('POST', url, {});
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
  } finally {
    config.replayAi.ratePerHour = before;
    p = prev;
  }
});

test('errors ↔ replays: list carries the latest replayable occurrence, detail lists touched sessions with the error time', async () => {
  const recorded = await session(true);
  const list = (await A.client.req('GET', `${base()}/issues?status=open,regressed,resolved,ignored&limit=200`)).json.items as { fingerprint: string; id: string; replay: { sessionId: string; ts: string } | null }[];
  const issue = list.find((i) => i.fingerprint === `fp-${recorded}`)!;
  assert.equal(issue.replay?.sessionId, recorded);
  assert.equal(Date.parse(issue.replay!.ts), t0 + 5000);
  const plain = await session(false);
  assert.equal((await A.client.req('GET', `${base()}/issues?limit=200`)).json.items.find((i: { fingerprint: string }) => i.fingerprint === `fp-${plain}`).replay, null, 'no replay, no link');

  const d = (await A.client.req('GET', `${base()}/issues/${issue.id}`)).json;
  assert.equal(d.sessions[0].id, recorded);
  assert.equal(Date.parse(d.sessions[0].errorAt), t0 + 5000);
  assert.equal(d.sessions[0].occurrences, 1);
});

test('MCP summarize_session: opt-in, summary without identifiers', async () => {
  svc.runner = fake;
  const sid = await session(true);
  const key = (await A.client.req('POST', `${base()}/api-keys`, { name: 'agent', scopes: ['read'] })).json.secret;
  const rpc = (method: string, params?: unknown) => new Client(h.base, { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' })
    .req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params });
  await A.client.req('PUT', `${base()}/mcp`, { mcpEnabled: true });
  const names = (await rpc('tools/list')).json.result.tools.map((t: { name: string }) => t.name);
  assert.ok(!names.includes('summarize_session'), 'off by default');
  const cur = (await A.client.req('GET', `${base()}/mcp`)).json;
  assert.ok(cur.catalog.find((t: { name: string; optIn: boolean }) => t.name === 'summarize_session').optIn);
  await A.client.req('PUT', `${base()}/mcp`, { mcpTools: [...cur.mcpTools, 'summarize_session'] });
  const r = (await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: sid, lang: 'fr' } })).json.result;
  assert.ok(!r.isError, r.content[0].text);
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.outcome, 'failure');
  assert.deepEqual(Object.keys(out).sort(), ['frictions', 'generatedAt', 'intent', 'outcome', 'reproSteps', 'segments', 'summary']);
  assert.ok(!r.content[0].text.includes('jane'));
  const missing = (await rpc('tools/call', { name: 'summarize_session', arguments: { sessionId: 'nope' } })).json.result;
  assert.ok(missing.isError);
});
