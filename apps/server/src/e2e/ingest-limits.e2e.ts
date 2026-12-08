// Ingestion guards against the real stack: monthly quotas, suspended organizations, CORS and security headers.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, signup, start, uuid7, type Harness } from './harness.js';
import type { UsageService } from '../core/usage.service.js';

let h: Harness;
let usage: UsageService;
const ORIGIN = 'https://shop.example.com';
const sdk = () => new Client(h.base, { origin: ORIGIN });
const nowIso = () => new Date().toISOString();
const ev = (over: Record<string, unknown> = {}) => ({ id: uuid7(), event: '$pageview', ts: nowIso(), distinct_id: 'anon_1', ...over });
const send = (key: string, batch: unknown[]) => sdk().req('POST', '/i/v1/events', { api_key: key, sent_at: nowIso(), batch });
const chunk = (n = 1) => gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }], pad: 'x'.repeat(n) })));
const upload = (key: string, sid: string, seq: number, body = chunk()) => sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${key}&seq=${seq}`, body, { 'content-type': 'text/plain' });

before(async () => {
  h = await start();
  usage = h.app.get((await import('../core/usage.service.js')).UsageService, { strict: false });
});
after(() => h?.close());

/** A fresh organization on a plan with these limits, and a project of it (the project context is cached 30 s: set everything before the first call). */
async function tenant(limits: object, patch: object = {}) {
  const o = await signup(h.base, 'lim');
  const plan = (await h.owner.query(`INSERT INTO plans (name, limits) VALUES ($1, $2::jsonb) RETURNING id`, [`plan-${randomUUID()}`, JSON.stringify(limits)])).rows[0].id;
  await h.owner.query(`UPDATE organizations SET plan_id = $1 WHERE id = $2`, [plan, o.orgId]);
  const p = (await o.client.req('POST', '/api/v1/projects', { name: `lim-${randomUUID()}`, allowedOrigins: [ORIGIN], ...patch })).json as { id: string; publicKey: string };
  return { ...o, p };
}

test('monthly event quota: events are stored up to the limit, then 429 with Retry-After; replay and flags are not concerned', async () => {
  const T = await tenant({ events_per_month: 3 });
  assert.equal((await send(T.p.publicKey, [ev()])).status, 202);
  usage.add(T.orgId, 'events', 2); // 1 stored + 2 = 3 = the limit
  const r = await send(T.p.publicKey, [ev()]);
  assert.equal(r.status, 429, r.text);
  assert.equal(r.headers.get('retry-after'), '3600');
  assert.match(r.text, /Monthly event quota/);
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE project_id = $1', [T.p.id])).rows[0].n, 1, 'nothing stored once over the quota');
  assert.equal((await upload(T.p.publicKey, uuid7(), 0)).status, 202, 'replay has its own quotas');
});

test('monthly replay storage quota: 429 on every chunk once the bytes are used, even for a session already started', async () => {
  const T = await tenant({ replay_bytes_per_month: 500 });
  const sid = uuid7();
  assert.equal((await upload(T.p.publicKey, sid, 0)).status, 202);
  usage.add(T.orgId, 'replay_bytes', 500);
  const r = await upload(T.p.publicKey, sid, 1);
  assert.equal(r.status, 429, r.text);
  assert.match(r.text, /replay storage quota/);
  assert.equal(r.headers.get('retry-after'), '3600');
  assert.equal((await upload(T.p.publicKey, uuid7(), 0)).status, 429);
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM replay_chunks WHERE project_id = $1', [T.p.id])).rows[0].n, 1);
  assert.equal((await upload(T.p.publicKey, sid, 0)).json.duplicate, true, 'a retry of a stored chunk is still answered as a duplicate');
});

test('monthly replay session quota: a session already started keeps recording, a new one is a 429', async () => {
  const T = await tenant({ replay_sessions_per_month: 1 });
  const first = uuid7();
  assert.equal((await upload(T.p.publicKey, first, 0)).status, 202);
  assert.equal(await usage.current(T.orgId, 'replay_sessions'), 1);
  const second = await upload(T.p.publicKey, uuid7(), 0);
  assert.equal(second.status, 429, second.text);
  assert.match(second.text, /Monthly replay quota/);
  assert.equal((await upload(T.p.publicKey, first, 1)).status, 202, 'the running session is not cut off');
  assert.equal((await h.owner.query('SELECT count(DISTINCT session_id)::int n FROM replay_chunks WHERE project_id = $1', [T.p.id])).rows[0].n, 1);
});

test('project replay quota (replayQuotaMonth): the Nth+1 new session of the month is a 429, other projects of the organization are free', async () => {
  const T = await tenant({}, { replayQuotaMonth: 2 });
  const other = (await T.client.req('POST', '/api/v1/projects', { name: `other-${randomUUID()}`, allowedOrigins: [ORIGIN] })).json as { publicKey: string };
  const a = uuid7();
  assert.equal((await upload(T.p.publicKey, a, 0)).status, 202);
  assert.equal((await upload(T.p.publicKey, uuid7(), 0)).status, 202);
  const third = await upload(T.p.publicKey, uuid7(), 0);
  assert.equal(third.status, 429, third.text);
  assert.match(third.text, /Project replay quota/);
  assert.equal((await upload(T.p.publicKey, a, 1)).status, 202, 'a running session continues');
  assert.equal((await upload(other.publicKey, uuid7(), 0)).status, 202);
});

test('a suspended organization: 403 on every ingestion route, and the doctor says why', async () => {
  const T = await tenant({});
  await h.owner.query(`UPDATE organizations SET status = 'suspended' WHERE id = $1`, [T.orgId]);
  const key = T.p.publicKey;
  assert.equal((await send(key, [ev()])).status, 403);
  assert.equal((await upload(key, uuid7(), 0)).status, 403);
  assert.equal((await sdk().req('GET', `/i/v1/config?key=${key}`)).status, 403);
  assert.equal((await sdk().req('GET', `/i/v1/flags/definitions?key=${key}`)).status, 403);
  assert.equal((await sdk().req('POST', '/i/v1/flags', { api_key: key, distinct_id: 'u' })).status, 403);
  assert.equal((await sdk().req('POST', '/i/v1/consent', { api_key: key, consent_id: 'c', policy_version: 1, choices: {}, source: 'banner' })).status, 403);
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE project_id = $1', [T.p.id])).rows[0].n, 0);
  const doctor = (await sdk().req('GET', `/i/v1/doctor?key=${key}&origin=${encodeURIComponent(ORIGIN)}`)).json;
  assert.equal(doctor.ok, false);
  const org = doctor.checks.find((c: { id: string }) => c.id === 'organization');
  assert.equal(org.ok, false);
  assert.match(org.message, /suspended/);
  assert.ok(org.fix);
});

test('CORS: any Origin gets the preflight answered, the origin itself is checked per key, no credentials are ever allowed', async () => {
  const T = await tenant({});
  const pre = await new Client(h.base).req('OPTIONS', '/i/v1/events', undefined, { origin: 'https://anywhere.example', 'access-control-request-method': 'POST' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://anywhere.example');
  assert.equal(pre.headers.get('vary'), 'Origin');
  assert.equal(pre.headers.get('access-control-allow-methods'), 'GET, POST');
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Seq/);
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-App-Id/);
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /If-None-Match/);
  assert.equal(pre.headers.get('access-control-max-age'), '86400');
  assert.equal(pre.headers.get('access-control-allow-credentials'), null, 'cookies and credentials never cross origins on ingestion');
  assert.equal((await new Client(h.base).req('OPTIONS', '/i/v1/replay/x/chunks', undefined, { origin: 'https://a.example' })).status, 204);
  // Real calls carry the CORS headers too, accepted or refused.
  const ok = await sdk().req('GET', `/i/v1/config?key=${T.p.publicKey}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  assert.match(ok.headers.get('access-control-expose-headers') ?? '', /ETag/);
  const refused = await new Client(h.base, { origin: 'https://evil.example' }).req('GET', `/i/v1/config?key=${T.p.publicKey}`);
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('access-control-allow-origin'), 'https://evil.example', 'the browser can read the refusal');
  // No Origin (server, mobile): no CORS headers at all.
  const plain = await new Client(h.base).req('GET', `/i/v1/config?key=${T.p.publicKey}`);
  assert.equal(plain.headers.get('access-control-allow-origin'), null);
  // The dashboard API is not open to other origins.
  const api = await new Client(h.base).req('OPTIONS', '/api/v1/projects', undefined, { origin: 'https://evil.example' });
  assert.equal(api.headers.get('access-control-allow-origin'), null);
});

test('security headers on every response, the framework banner off', async () => {
  for (const path of ['/healthz', '/i/v1/doctor?key=pk_nope', '/api/v1/auth/config', '/api/v1/projects']) {
    const r = await new Client(h.base).req('GET', path);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'self'; base-uri 'self'; object-src 'none'", path);
    assert.match(r.headers.get('permissions-policy') ?? '', /camera=\(\), microphone=\(\), geolocation=\(\)/, path);
    assert.equal(r.headers.get('strict-transport-security'), null, `${path}: the e2e instance is plain http`);
    assert.equal(r.headers.get('x-powered-by'), null, path);
  }
});
