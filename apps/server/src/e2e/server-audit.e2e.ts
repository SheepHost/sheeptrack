// Server audit regressions (projects, analytics, retention...) against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;

before(async () => {
  h = await start();
  A = await signup(h.base, 'audit');
});
after(() => h?.close());

test('project timezone: an unknown zone is a 400 on create and update, a valid one is stored; a legacy bad zone does not break the analyses', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `tz-${randomUUID()}`, timezone: 'America/New_York' })).json.id as string;
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pid}`)).json.timezone, 'America/New_York');
  assert.equal((await A.client.req('POST', '/api/v1/projects', { name: 'bad-tz', timezone: 'Mars/Phobos' })).status, 400);
  for (const tz of ['Mars/Phobos', '+01:00', 'Europe/Pariss', '']) {
    const r = await A.client.req('PATCH', `/api/v1/projects/${pid}`, { timezone: tz });
    assert.equal(r.status, 400, `${JSON.stringify(tz)} → ${r.status} ${r.text}`);
  }
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pid}`)).json.timezone, 'America/New_York', 'refused updates change nothing');
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${pid}`, { timezone: 'Asia/Tokyo' })).status, 200);
  // A zone stored before the validation existed: analyses fall back to UTC instead of failing in SQL.
  const legacy = (await A.client.req('POST', '/api/v1/projects', { name: `tz-legacy-${randomUUID()}` })).json.id as string;
  await h.owner.query(`UPDATE projects SET timezone = 'Mars/Phobos' WHERE id = $1`, [legacy]);
  const r = await A.client.req('POST', `/api/v1/projects/${legacy}/analytics/trends`, { interval: 'day', series: [{ id: 'A', event: '$pageview' }] });
  assert.equal(r.status, 201, r.text);
});

test('replay chunks: the share-link route stays no-store, the admin route keeps its 5 minute private cache', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `cache-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, p.id);
  const sdk = new Client(h.base, { origin: 'https://shop.example.com' });
  const sid = uuid7();
  const chunk = gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }] })));
  assert.equal((await sdk.req('POST', `/i/v1/replay/${sid}/chunks?key=${p.publicKey}&seq=0`, chunk, { 'content-type': 'text/plain' })).status, 202);
  const link = await A.client.req('POST', `/api/v1/projects/${p.id}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const shared = await sdk.req('GET', `/api/v1/share/${link.json.token}/sessions/${sid}/replay/0`);
  assert.equal(shared.status, 200);
  assert.equal(shared.headers.get('cache-control'), 'no-store');
  assert.equal(shared.headers.get('content-encoding'), 'gzip');
  const admin = await A.client.req('GET', `/api/v1/projects/${p.id}/sessions/${sid}/replay/0`);
  assert.equal(admin.status, 200);
  assert.equal(admin.headers.get('cache-control'), 'private, max-age=300');
});

test('malformed analysis specs are 400s: formulas, cursors, property filter operands (were NaN or a 500)', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `spec-${randomUUID()}`, timezone: 'UTC' })).json.id as string;
  const api = (p: string) => `/api/v1/projects/${pid}${p}`;
  const trends = (body: object) => A.client.req('POST', api('/analytics/trends'), { interval: 'day', series: [{ id: 'A', event: '$pageview' }, { id: 'B', event: '$pageview' }], ...body });
  assert.equal((await trends({ formula: 'A/B' })).status, 201);
  for (const formula of ['A+', '()', '(A', 'A B', '*A']) {
    const r = await trends({ formula });
    assert.equal(r.status, 400, `${formula} → ${r.status} ${r.text}`);
  }
  const id = randomUUID();
  const cur = (s: string) => Buffer.from(s).toString('base64url');
  for (const ts of ['1', '2026', '2026-02-31T00:00:00.000Z']) assert.equal((await A.client.req('GET', api(`/events?cursor=${cur(`${ts}|${id}`)}`))).status, 400, ts);
  assert.equal((await A.client.req('GET', api(`/events?cursor=${cur(`2026-01-01T00:00:00.000Z|${id}`)}`))).status, 200);
  const scur = (v: string) => Buffer.from(JSON.stringify([v, 's1'])).toString('base64url');
  assert.equal((await A.client.req('GET', api(`/sessions?cursor=${scur('1')}`))).status, 400);
  assert.equal((await A.client.req('GET', api(`/sessions?cursor=${scur('2026-01-01T00:00:00.000Z')}`))).status, 200);
  assert.equal((await A.client.req('GET', api('/sessions?flag=novalue'))).status, 400);
  const filter = (f: object) => trends({ filters: { properties: [f] } });
  assert.equal((await filter({ key: 'plan', op: 'eq', value: 'pro' })).status, 201);
  assert.equal((await filter({ key: 'plan', op: 'set' })).status, 201);
  for (const f of [{ key: 'plan', op: 'eq' }, { key: 'n', op: 'gt', value: 'abc' }, { key: 'n', op: 'lt' }, { key: 'plan', op: 'in', value: [] }]) {
    const r = await filter(f);
    assert.equal(r.status, 400, `${JSON.stringify(f)} → ${r.status}`);
  }
  assert.equal((await A.client.req('POST', api('/analytics/retention'), { startEvent: 'x'.repeat(201), returnEvent: 'b', period: 'day' })).status, 400);
});

test('flags: a dependsOn chain of more than 20 flags is refused (the 20th is the longest accepted), also by an update', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `deps-${randomUUID()}`, timezone: 'UTC' })).json.id as string;
  const create = (key: string, dependsOn?: string) => A.client.req('POST', `/api/v1/projects/${pid}/flags`, { key, environment: 'dev', ...(dependsOn ? { dependsOn } : {}) });
  assert.equal((await create('f0')).status, 201);
  for (let i = 1; i <= 20; i++) {
    const r = await create(`f${i}`, `f${i - 1}`);
    assert.equal(r.status, 201, `f${i} depends on ${i} flags above: ${r.text}`);
  }
  const tooLong = await create('f21', 'f20');
  assert.equal(tooLong.status, 400, tooLong.text);
  assert.match(tooLong.text, /more than 20/);
  const free = (await create('free')).json;
  const upd = await A.client.req('PATCH', `/api/v1/projects/${pid}/flags/${free.id}`, { dependsOn: 'f20' });
  assert.equal(upd.status, 400, upd.text);
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${pid}/flags/${free.id}`, { dependsOn: 'f19' })).status, 200, '20 flags above is fine');
});

test('withOrg: a statement timeout cancels the statement in PostgreSQL; without the option nothing changes', async () => {
  const { PrismaService } = await import('../core/prisma.service.js');
  const prisma = h.app.get(PrismaService);
  const sleep = (ms: number, opts?: { statementTimeoutMs?: number }) => prisma.withOrg(A.orgId, (tx) => tx.$queryRaw`SELECT pg_sleep(${ms / 1000}::float8)::text AS s`, opts);
  const t0 = Date.now();
  await assert.rejects(sleep(3000, { statementTimeoutMs: 200 }), (e: { meta?: { driverAdapterError?: { cause?: { code?: string } } } }) => e.meta?.driverAdapterError?.cause?.code === '57014');
  assert.ok(Date.now() - t0 < 2500, 'cancelled long before the sleep ended');
  await sleep(300); // no option: runs to the end
  await sleep(100, { statementTimeoutMs: 5000 }); // under the limit: runs to the end
  // The setting is local to the transaction: the next one on the same connection has none.
  const [{ t }] = await prisma.withOrg(A.orgId, (tx) => tx.$queryRaw<{ t: string }[]>`SELECT current_setting('statement_timeout') AS t`);
  assert.equal(t, '0');
});

test('GET /sessions: a country list over 50 codes is a 400', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `cty-${randomUUID()}` })).json.id as string;
  const codes = (n: number) => Array.from({ length: n }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`).join(',');
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pid}/sessions?country=${codes(50)}`)).status, 200);
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pid}/sessions?country=${codes(51)}`)).status, 400);
});

test('live feed: a sixth SSE stream of the same user is a 429, closing one frees a slot', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `live-${randomUUID()}` })).json.id as string;
  const cookie = [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const open = (ctl: AbortController) => fetch(`${h.base}/api/v1/projects/${pid}/live`, { headers: { cookie, accept: 'text/event-stream' }, signal: ctl.signal });
  const ctls = Array.from({ length: 6 }, () => new AbortController());
  const ok: Response[] = [];
  for (const c of ctls.slice(0, 5)) { const r = await open(c); assert.equal(r.status, 200); ok.push(r); }
  const sixth = await open(ctls[5]);
  if (sixth.status !== 429) { for (const c of ctls) c.abort(); } // an open stream never ends: do not read it
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers.get('retry-after')) > 0);
  // Close the first one: the server notices the closed connection and frees the slot (poll for it, it is not instantaneous).
  ctls[0].abort();
  await ok[0].body?.cancel().catch(() => undefined);
  let status = 429;
  const reopened = new AbortController();
  for (let i = 0; i < 40 && status === 429; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const r = await open(reopened);
    status = r.status;
    if (status !== 200) await r.text();
  }
  assert.equal(status, 200, 'a slot was freed by the closed stream');
  for (const c of [...ctls, reopened]) c.abort();
});

test('project fields: null is not a value (a PATCH with null on a required column was a 500), replayQuotaMonth: null removes the quota', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: `nulls-${randomUUID()}`, replayQuotaMonth: 5 })).json.id as string;
  for (const field of ['name', 'timezone', 'allowedOrigins', 'allowedAppIds', 'environmentDefault', 'eventSampleRate', 'sessionSampleRate', 'replaySampleRate', 'retentionEventsDays', 'retentionReplayDays', 'settings']) {
    const r = await A.client.req('PATCH', `/api/v1/projects/${pid}`, { [field]: null });
    assert.equal(r.status, 400, `${field}: null → ${r.status} ${r.text}`);
  }
  const cleared = await A.client.req('PATCH', `/api/v1/projects/${pid}`, { replayQuotaMonth: null });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.replayQuotaMonth, null);
  assert.equal((await A.client.req('POST', '/api/v1/projects', { name: `nulls2-${randomUUID()}`, timezone: null })).status, 400);
});
