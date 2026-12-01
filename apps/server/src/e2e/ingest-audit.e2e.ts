// Server audit regressions of the ingestion front door, against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
/** No published consent config: the server trusts the client's consent claim. */
let open: { id: string; publicKey: string };
/** Published consent config: claims are checked against consent_logs. */
let managed: { id: string; publicKey: string };
const sdk = () => new Client(h.base, { origin: 'https://shop.example.com' });
const nowIso = () => new Date().toISOString();
const ev = (over: Record<string, unknown> = {}) => ({ id: uuid7(), event: '$pageview', ts: nowIso(), distinct_id: 'anon_1', ...over });
const send = (key: string, batch: unknown[], extra: Record<string, unknown> = {}) =>
  sdk().req('POST', '/i/v1/events', { api_key: key, sent_at: nowIso(), batch, ...extra });

before(async () => {
  h = await start();
  A = await signup(h.base, 'ingest-audit');
  const mk = async (name: string) => (await A.client.req('POST', '/api/v1/projects', { name, allowedOrigins: ['https://shop.example.com'] })).json;
  open = await mk('open');
  managed = await mk('managed');
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at)
    VALUES ($1, $2, 1, '[{"key":"replay","required":false}]', '{"validity_days":180}', now())`, [managed.id, A.orgId]);
});
after(() => h?.close());

test('a NUL or a lone surrogate refuses that event only: the rest of the batch is stored (was a 500, retried for ever)', async () => {
  const good = ev({ session_id: `ses_${randomUUID()}` });
  const bad = [
    ev({ event: 'a\u0000b' }), ev({ distinct_id: 'u\u0000' }), ev({ session_id: 's\u0000' }),
    ev({ props: { nested: { list: [{ x: 'y\u0000' }] } } }), ev({ props: { text: '\ud800' } }), ev({ props: { 'k\u0000': 1 } }),
    ev({ event: '$identify', identified: true, anonymous_id: 'a\u0000', distinct_id: 'user-1' }),
    ev({ event: '$error', props: { type: 'E', message: 'm\u0000' } }),
  ];
  const r = await send(open.publicKey, [...bad, good]);
  assert.equal(r.status, 202, r.text);
  assert.deepEqual(r.json, { accepted: 1, duplicates: 0, rejected: bad.length });
  const stored = (await h.owner.query('SELECT id FROM events WHERE project_id = $1', [open.id])).rows.map((x) => x.id);
  assert.deepEqual(stored, [good.id]);
  // An error whose fingerprint is cut in the middle of an emoji is stored (the half emoji used to fail the INSERT).
  const e = ev({ event: '$error', props: { type: 'E', message: 'm', fingerprint: `${'a'.repeat(127)}😀` } });
  assert.deepEqual((await send(open.publicKey, [e])).json, { accepted: 1, duplicates: 0, rejected: 0 });
  assert.equal((await h.owner.query(`SELECT props->>'fingerprint' f FROM events WHERE id = $1`, [e.id])).rows[0].f, 'a'.repeat(127));
});

test('a NUL in the key, the consent id, a distinct id or a replay chunk is a clean 4xx (was a 500)', async () => {
  assert.equal((await sdk().req('GET', `/i/v1/config?key=${open.publicKey}%00`)).status, 400, 'query string: refused by the global text guard');
  assert.equal((await sdk().req('POST', '/i/v1/events', { api_key: `${open.publicKey}\u0000`, sent_at: '', batch: [ev()] })).status, 401);
  assert.equal((await sdk().req('GET', `/i/v1/doctor?key=${open.publicKey}%00`)).status, 400);
  const c = await sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: 'c\u0000', policy_version: 1, choices: { replay: true }, source: 'banner' });
  assert.equal(c.status, 400, c.text);
  // A NUL in the consent id of a batch only means "no proof of consent": the identified event is dropped, the batch goes through.
  const withBadConsent = await send(managed.publicKey, [ev(), ev({ event: '$identify', identified: true, distinct_id: 'user-2', traits: { a: 1 } })], { consent: { id: 'c\u0000', categories: { personalization: true } } });
  assert.equal(withBadConsent.status, 202, withBadConsent.text);
  assert.deepEqual(withBadConsent.json, { accepted: 1, duplicates: 0, rejected: 1 });
  const flags = await sdk().req('POST', '/i/v1/flags', { api_key: open.publicKey, distinct_id: 'x\u0000' });
  assert.equal(flags.status, 400, flags.text);
  const chunk = (did: string) => gzipSync(Buffer.from(JSON.stringify({ distinct_id: did, consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }] })));
  const r = await sdk().req('POST', `/i/v1/replay/${uuid7()}/chunks?key=${open.publicKey}&seq=0`, chunk('anon\u0000'), { 'content-type': 'text/plain' });
  assert.equal(r.status, 400, r.text);
  const ok = await sdk().req('POST', `/i/v1/replay/${uuid7()}/chunks?key=${open.publicKey}&seq=0`, chunk('anon_1'), { 'content-type': 'text/plain' });
  assert.equal(ok.status, 202, ok.text);
});

test('analyses: a NUL in a property filter, a name or a cursor is a 400 (was a 500)', async () => {
  const api = (p: string) => `/api/v1/projects/${open.id}${p}`;
  const range = { dateFrom: new Date(Date.now() - 86400_000).toISOString(), dateTo: nowIso() };
  const filter = (f: object) => ({ filters: { ...range, properties: [f] } });
  const trends = (body: object) => A.client.req('POST', api('/analytics/trends'), { interval: 'day', series: [{ id: 'A', event: '$pageview' }], ...body });
  assert.equal((await trends(filter({ key: 'plan', op: 'eq', value: 'x' }))).status, 201);
  for (const f of [{ key: 'plan\u0000', op: 'eq', value: 'x' }, { key: 'plan', op: 'eq', value: 'x\u0000' }, { key: 'plan', op: 'in', value: ['a', '\u0000'] }, { key: 'plan', op: 'contains', value: '\ud800' }]) {
    const r = await trends(filter(f));
    assert.equal(r.status, 400, `${JSON.stringify(f)} → ${r.status} ${r.text}`);
  }
  assert.equal((await trends({ series: [{ id: 'A', event: 'e\u0000' }] })).status, 400);
  const funnel = await A.client.req('POST', api('/analytics/funnel'), { steps: [{ event: 'a' }, { event: 'b', properties: [{ key: 'k', op: 'eq', value: '\u0000' }] }] });
  assert.equal(funnel.status, 400, funnel.text);
  // Query string (GET /events): the raw %00 and a NUL carried by the JSON `properties` parameter.
  assert.equal((await A.client.req('GET', api('/events?name=a%00b'))).status, 400);
  assert.equal((await A.client.req('GET', api('/events?cursor=%00'))).status, 400);
  const props = encodeURIComponent(JSON.stringify([{ key: 'plan', op: 'eq', value: 'x\u0000' }]));
  const viaJson = await A.client.req('GET', api(`/events?properties=${props}`));
  assert.equal(viaJson.status, 400, viaJson.text);
  assert.equal((await A.client.req('GET', api('/events'))).status, 200);
});

test('the same UUID in upper and lower case inside one batch is one event: sessions, errors and issues count it once', async () => {
  const sid = `ses_${randomUUID()}`;
  const ts = nowIso();
  const id = uuid7();
  const err = (eid: string) => ev({ id: eid, ts, event: '$error', session_id: sid, distinct_id: 'case-user', props: { type: 'CaseError', message: 'same id twice' } });
  const r = await send(open.publicKey, [err(id.toUpperCase()), err(id)]);
  assert.equal(r.status, 202, r.text);
  assert.deepEqual(r.json, { accepted: 1, duplicates: 1, rejected: 0 });
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE id = $1', [id])).rows[0].n, 1);
  assert.equal((await h.owner.query('SELECT error_count FROM sessions WHERE project_id = $1 AND id = $2', [open.id, sid])).rows[0].error_count, 1);
  assert.equal(Number((await h.owner.query(`SELECT count FROM issues WHERE project_id = $1 AND title = 'CaseError: same id twice'`, [open.id])).rows[0].count), 1);
  // A retry in the other case is a duplicate, nothing is counted again.
  assert.deepEqual((await send(open.publicKey, [err(id.toUpperCase())])).json, { accepted: 0, duplicates: 1, rejected: 0 });
  assert.equal((await h.owner.query('SELECT error_count FROM sessions WHERE project_id = $1 AND id = $2', [open.id, sid])).rows[0].error_count, 1);
});

test('replay endpoints: seq, session id and frames body are validated (400), a valid frames chunk is stored once', async () => {
  const consent = { categories: { replay: true } };
  const body = (extra: object) => gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }], ...extra })));
  const frames = [{ ts: Date.now(), w: 360, h: 640, mime: 'image/jpeg', data: 'AAAA' }];
  const chunks = (sid: string, seq: string | null, b = body({}), headers: Record<string, string> = {}) =>
    sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${open.publicKey}${seq === null ? '' : `&seq=${encodeURIComponent(seq)}`}`, b, { 'content-type': 'text/plain', ...headers });
  const sid = uuid7();
  for (const seq of ['', '0x10', '1e3', ' 5', '5 ', '-1', '1.5', '1000001', '99999999', 'abc']) {
    const r = await chunks(sid, seq);
    assert.equal(r.status, 400, `seq=${JSON.stringify(seq)} → ${r.status} ${r.text}`);
  }
  assert.equal((await chunks(sid, null)).status, 400, 'no seq at all');
  assert.equal((await chunks(sid, '1', body({}), { 'x-seq': '0x10' })).status, 400, 'the header wins and is validated too');
  assert.equal((await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${open.publicKey}&seq=1&seq=2`, body({}), { 'content-type': 'text/plain' })).status, 400, 'repeated seq');
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM replay_chunks WHERE session_id = $1', [sid])).rows[0].n, 0, 'nothing stored under a guessed number');
  assert.equal((await chunks(sid, '1000000')).status, 202, 'the upper bound itself is valid');
  assert.equal((await chunks(sid, '007')).status, 202);
  assert.deepEqual((await h.owner.query('SELECT seq FROM replay_chunks WHERE session_id = $1 ORDER BY seq', [sid])).rows.map((r) => r.seq), [7, 1000000]);

  // ('.' and '..' are normalised away by the URL parser before the request leaves: SESSION_ID_RE's unit test covers them)
  for (const bad of ['a b', 'x'.repeat(201), 'sid$', 'a\\b']) {
    const r = await sdk().req('POST', `/i/v1/replay/${encodeURIComponent(bad)}/chunks?key=${open.publicKey}&seq=0`, body({}), { 'content-type': 'text/plain' });
    assert.equal(r.status, 400, `session id ${JSON.stringify(bad).slice(0, 20)} → ${r.status}`);
  }

  const fsid = uuid7();
  const framesUrl = (seq: number) => `/i/v1/replay/${fsid}/frames?key=${open.publicKey}&seq=${seq}`;
  const post = (seq: number, b: Buffer, headers: Record<string, string> = {}) => sdk().req('POST', framesUrl(seq), b, { 'content-type': 'text/plain', ...headers });
  assert.equal((await post(0, body({}))).status, 400, 'frames kind without a frames array');
  assert.equal((await post(0, body({ frames: 'nope' }))).status, 400);
  assert.equal((await post(0, gzipSync(Buffer.from('not json')))).status, 400);
  assert.equal((await post(0, gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'a', consent, first_ts: 1, last_ts: 2, frames }))))).status, 400, 'no events array');
  assert.equal((await sdk().req('POST', `/i/v1/replay/${fsid}/frames?key=${open.publicKey}&seq=1e1`, body({ frames }), { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await sdk().req('POST', `/i/v1/replay/${encodeURIComponent('a b')}/frames?key=${open.publicKey}&seq=0`, body({ frames }), { 'content-type': 'text/plain' })).status, 400, 'invalid session id');
  assert.equal((await post(0, body({ frames: [] }), { 'x-seq': '12' })).status, 202, 'x-seq wins over ?seq=');
  const ok = await post(0, body({ frames }));
  assert.deepEqual(ok.json, { stored: true });
  assert.deepEqual((await post(0, body({ frames }))).json, { duplicate: true });
  const rows = (await h.owner.query(`SELECT seq, kind, has_full_snapshot FROM replay_chunks WHERE session_id = $1 ORDER BY seq`, [fsid])).rows;
  assert.deepEqual(rows, [{ seq: 0, kind: 'frames', has_full_snapshot: true }, { seq: 12, kind: 'frames', has_full_snapshot: false }]);
});

test('replay quotas: concurrent first chunks count a session once and never overshoot the project quota', async () => {
  const { UsageService } = await import('../core/usage.service.js');
  const usage = h.app.get(UsageService);
  const consent = { categories: { replay: true } };
  const chunk = () => gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }] })));
  const up = (key: string, sid: string, seq: number) => sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${key}&seq=${seq}`, chunk(), { 'content-type': 'text/plain' });

  // Eight chunks of one new session arrive together: the session counts once.
  const q = (await A.client.req('POST', '/api/v1/projects', { name: `quota-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  const before = await usage.current(A.orgId, 'replay_sessions');
  const sid = uuid7();
  const rs = await Promise.all(Array.from({ length: 8 }, (_, seq) => up(q.publicKey, sid, seq)));
  assert.deepEqual(rs.map((r) => r.status), Array(8).fill(202));
  assert.equal(await usage.current(A.orgId, 'replay_sessions') - before, 1);

  // Project quota of 2 sessions a month: six new sessions at once store exactly two, the others get 429.
  await A.client.req('PATCH', `/api/v1/projects/${q.id}`, { replayQuotaMonth: 2 });
  await h.owner.query(`DELETE FROM sessions WHERE project_id = $1`, [q.id]); // the first session above does not count here
  await h.owner.query(`DELETE FROM replay_chunks WHERE project_id = $1`, [q.id]);
  const { IngestService } = await import('../ingest/ingest.service.js');
  const ing = h.app.get(IngestService);
  ing.invalidate(q.id);
  (ing as unknown as { projects: { delete(k: string): void } }).projects.delete(q.publicKey); // the project context is cached for 30 s
  const many = await Promise.all(Array.from({ length: 6 }, () => up(q.publicKey, uuid7(), 0)));
  const statuses = many.map((r) => r.status).sort();
  assert.deepEqual(statuses, [202, 202, 429, 429, 429, 429], many.map((r) => r.text).join(' '));
  assert.equal((await h.owner.query(`SELECT count(*)::int n FROM sessions WHERE project_id = $1 AND has_replay`, [q.id])).rows[0].n, 2);
  // The four refused uploads left no object behind (the quota is decided after the upload, under the lock).
  const { S3Service } = await import('../core/s3.service.js');
  const s3 = h.app.get(S3Service);
  const left = await s3.client.send(new ListObjectsV2Command({ Bucket: s3.bucket, Prefix: `o/${A.orgId}/p/${q.id}/s/` }));
  assert.equal(left.Contents?.length, 8 + 2, 'the 8 chunks of the first session and the 2 admitted sessions');
});

test('a project with replay disabled in its settings refuses replay chunks (403), like the SDK config tells it', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `noreplay-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'], settings: { replay: { enabled: false } } })).json;
  const cfg = await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`);
  assert.equal(cfg.json.replay.enabled, false);
  const chunk = gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent: { categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }] })));
  for (const kind of ['chunks', 'frames']) {
    const sid = uuid7();
    const r = await sdk().req('POST', `/i/v1/replay/${sid}/${kind}?key=${p.publicKey}&seq=0`, chunk, { 'content-type': 'text/plain' });
    assert.equal(r.status, 403, `${kind}: ${r.text}`);
    assert.equal((await h.owner.query('SELECT count(*)::int n FROM replay_chunks WHERE session_id = $1', [sid])).rows[0].n, 0);
  }
  // Events are not replay: they still go through.
  assert.equal((await send(p.publicKey, [ev()])).json.accepted, 1);
  // Enabled (or unset) keeps working.
  const on = (await A.client.req('POST', '/api/v1/projects', { name: `replay-on-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'], settings: { replay: { enabled: true } } })).json;
  assert.equal((await sdk().req('POST', `/i/v1/replay/${uuid7()}/chunks?key=${on.publicKey}&seq=0`, chunk, { 'content-type': 'text/plain' })).status, 202);
});

test('flags: environment selection (definitions and server evaluation) and a client-supplied country is ignored', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `flags-env-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'], environmentDefault: 'dev' })).json;
  const flag = (key: string, env: string, filters: object[] = []) => h.owner.query(
    `INSERT INTO feature_flags (project_id, organization_id, key, environment, active, rollout_percent, filters) VALUES ($1, $2, $3, $4, true, 100, $5::jsonb)`,
    [p.id, A.orgId, key, env, JSON.stringify(filters)]);
  await flag('only-prod', 'prod');
  await flag('only-dev', 'dev');
  await flag('both', 'prod');
  await flag('both', 'dev');
  await flag('fr-only', 'dev', [{ conditions: [{ property: 'country', operator: 'eq', value: 'FR' }] }]);
  const keys = async (q: string) => (await sdk().req('GET', `/i/v1/flags/definitions?key=${p.publicKey}${q}`)).json.flags.map((f: { key: string }) => f.key).sort();
  assert.deepEqual(await keys('&env=prod'), ['both', 'only-prod']);
  assert.deepEqual(await keys('&env=dev'), ['both', 'only-dev'], 'server_only (country) flags are not served to SDKs');
  assert.deepEqual(await keys(''), ['both', 'only-dev'], 'no env: the project default (dev)');
  assert.deepEqual(await keys('&env=staging'), ['both', 'only-dev'], 'unknown env: the project default');

  const evalKeys = async (environment?: string, properties?: object) =>
    Object.entries((await sdk().req('POST', '/i/v1/flags', { api_key: p.publicKey, distinct_id: `u-${randomUUID()}`, ...(environment ? { environment } : {}), ...(properties ? { properties } : {}) })).json.flags as Record<string, { enabled: boolean }>)
      .filter(([, v]) => v.enabled).map(([k]) => k).sort();
  assert.deepEqual(await evalKeys('prod'), ['both', 'only-prod']);
  assert.deepEqual(await evalKeys('dev'), ['both', 'only-dev'], 'fr-only is evaluated and off: nobody has a GeoIP country in the tests');
  assert.deepEqual(await evalKeys(), ['both', 'only-dev']);
  assert.deepEqual(await evalKeys('staging'), ['both', 'only-dev']);
  assert.deepEqual(await evalKeys('dev', { country: 'FR' }), ['both', 'only-dev'], 'country claimed by the caller does not turn the flag on');
});

test('GET /i/v1/config: defaults, project settings and the published consent block, with the flags etag of the definitions', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', {
    name: `config-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'], eventSampleRate: 0.5, sessionSampleRate: 0.25, replaySampleRate: 0.1, environmentDefault: 'dev',
    settings: { replay: { triggers: { on_error: true }, mask: { all_inputs: false, ignore_url_params: ['token'] }, console: ['error', 'bogus'], canvas: true, iframe_parent_origins: ['https://a.example', 7] } },
  })).json;
  const cfg = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json;
  const defs = (await sdk().req('GET', `/i/v1/flags/definitions?key=${p.publicKey}`)).json;
  assert.equal(cfg.project_id, p.id);
  assert.equal(cfg.environment_default, 'dev');
  assert.deepEqual(cfg.sampling, { events: 0.5, sessions: 0.25 });
  assert.deepEqual(cfg.replay, {
    enabled: true, sample_rate: 0.1, triggers: { on_error: true }, mask: { all_inputs: false, block_selector: '[data-pt-block]', ignore_url_params: ['token'] },
    console: ['error'], canvas: true, cross_origin_iframes: false, iframe_parent_origins: ['https://a.example'],
  });
  assert.equal(cfg.consent, null, 'no published consent config');
  assert.equal(cfg.flags_etag, defs.etag);
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, texts, settings, published_at)
    VALUES ($1, $2, 3, '[{"key":"replay","required":false}]', '{"en":{"title":"Cookies"}}', '{"validity_days":90,"exempt_analytics":true,"regions":"always"}', now())`, [p.id, A.orgId]);
  const { IngestService } = await import('../ingest/ingest.service.js');
  h.app.get(IngestService).invalidate(p.id);
  const withConsent = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json;
  assert.deepEqual(withConsent.consent, {
    enabled: true, version: 3, exempt_analytics: true, respect_gpc: true, validity_days: 90, regions: 'always',
    categories: [{ key: 'replay', required: false }], texts: { en: { title: 'Cookies' } }, style: {},
  });
});

test('rotating the public key with no overlap revokes the old key at once, the 30 s project cache included', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `rotate-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  const probe = async (key: string) => (await sdk().req('GET', `/i/v1/config?key=${key}`)).status;
  const rotate = async (overlapDays: number) => {
    const r = await A.client.req('POST', `/api/v1/projects/${p.id}/rotate-public-key`, { overlapDays });
    assert.equal(r.status, 200, r.text);
    return r.json.publicKey as string;
  };
  const k1 = p.publicKey as string;
  assert.equal(await probe(k1), 200, 'probed BEFORE the rotation: the context is now cached');
  const k2 = await rotate(0);
  assert.equal(await probe(k1), 401, 'old key refused right after the rotation');
  assert.equal(await probe(k2), 200);
  // With an overlap the old key keeps working; rotating again with none drops it and the overlap key together.
  assert.equal(await probe(k2), 200);
  const k3 = await rotate(7);
  assert.equal(await probe(k2), 200, 'overlap');
  assert.equal(await probe(k3), 200);
  const k4 = await rotate(0);
  assert.deepEqual([await probe(k2), await probe(k3), await probe(k4)], [401, 401, 200]);
});

test('consent receipts: a withdrawal cannot grant, policy_version must fit an int (were a stored grant and a 500)', async () => {
  const rec = (over: object) => sdk().req('POST', '/i/v1/consent', { api_key: open.publicKey, consent_id: `c_${randomUUID()}`, policy_version: 1, choices: { analytics: false }, source: 'banner', ...over });
  assert.equal((await rec({ source: 'withdraw', choices: { analytics: true } })).status, 400);
  assert.equal((await rec({ source: 'withdraw', choices: { analytics: false, replay: true } })).status, 400);
  assert.equal((await rec({ source: 'withdraw', choices: { analytics: false } })).status, 202);
  assert.equal((await rec({ source: 'withdraw', choices: {} })).status, 202, 'withdrawing everything');
  assert.equal((await rec({ source: 'banner', choices: { analytics: true } })).status, 202, 'a banner receipt may grant');
  for (const v of [2147483648, 99999999999, -1, 1.5, '1', null]) assert.equal((await rec({ policy_version: v })).status, 400, String(v));
  assert.equal((await rec({ policy_version: 2147483647 })).status, 202, 'the largest int');
  assert.equal((await rec({ policy_version: 0 })).status, 202);
});
