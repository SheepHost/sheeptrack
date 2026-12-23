// Server audit regressions of the ingestion front door, against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { Client, dropConsent, signup, start, uuid7, type Harness } from './harness.js';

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
  await dropConsent(h, open.id, managed.id);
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
  for (const bad of ['', 'a'.repeat(201), 'a\nb']) assert.equal((await chunks(sid, '3', body({ distinct_id: bad }))).status, 400, `distinct_id ${JSON.stringify(bad).slice(0, 12)}`);
  assert.equal((await chunks(sid, '3', body({ distinct_id: 'a'.repeat(200) }))).status, 202, 'a 200-character distinct_id is kept whole');
  assert.equal((await h.owner.query('SELECT 1 FROM replay_chunks WHERE session_id = $1 AND seq = 3', [sid])).rows.length, 1);
  await h.owner.query('DELETE FROM replay_chunks WHERE session_id = $1 AND seq = 3', [sid]);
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
  await dropConsent(h, q.id);
  const before = await usage.current(A.orgId, 'replay_sessions');
  const sid = uuid7();
  const rs = await Promise.all(Array.from({ length: 8 }, (_, seq) => up(q.publicKey, sid, seq)));
  assert.deepEqual(rs.map((r) => r.status), Array(8).fill(202));
  assert.equal(await usage.current(A.orgId, 'replay_sessions') - before, 1);

  // Project quota of 2 sessions a month: six new sessions at once store exactly two, the others get 429.
  await A.client.req('PATCH', `/api/v1/projects/${q.id}`, { replayQuotaMonth: 2 });
  await h.owner.query(`DELETE FROM sessions WHERE project_id = $1`, [q.id]);
  await h.owner.query(`DELETE FROM project_usage WHERE project_id = $1`, [q.id]); // the first session above does not count here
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
  await dropConsent(h, p.id);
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
  await dropConsent(h, on.id);
  assert.equal((await sdk().req('POST', `/i/v1/replay/${uuid7()}/chunks?key=${on.publicKey}&seq=0`, chunk, { 'content-type': 'text/plain' })).status, 202);
});

test('flags: environment selection (definitions and server evaluation) and a client-supplied country is ignored', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `flags-env-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'], environmentDefault: 'dev' })).json;
  await dropConsent(h, p.id);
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
  await dropConsent(h, p.id); // the default banner every new project gets: this test starts from "none" and then publishes its own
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
  assert.equal(cfg.measurement, undefined, 'nothing ever published: the SDK falls back to its defaults (GPC respected)');
  assert.equal(cfg.flags_etag, defs.etag);
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, texts, settings, published_at)
    VALUES ($1, $2, 3, '[{"key":"replay","required":false}]', '{"en":{"title":"Cookies"}}', '{"validity_days":90,"exempt_analytics":true,"regions":"always"}', now())`, [p.id, A.orgId]);
  const { IngestService } = await import('../ingest/ingest.service.js');
  h.app.get(IngestService).invalidate(p.id);
  const withConsent = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json;
  assert.deepEqual(withConsent.consent, {
    enabled: true, version: 3, exempt_analytics: true, respect_gpc: true, validity_days: 90, regions: 'always',
    categories: [{ key: 'replay', required: false }], texts: { en: { title: 'Cookies', refuse_measurement: 'Also refuse audience measurement' } }, style: {},
  }, 'exempt measurement on: the banner gets its own refusal control, with a default label');
  assert.equal(withConsent.measurement, undefined, 'a served banner carries its own settings');
  // The banner switched off: no banner for the SDK (old SDKs keep reading consent: null), its settings in `measurement`.
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, texts, settings, published_at)
    VALUES ($1, $2, 4, '[]', '{}', '{"enabled":false,"exempt_analytics":true,"respect_gpc":false}', now())`, [p.id, A.orgId]);
  h.app.get(IngestService).invalidate(p.id);
  const off = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json;
  assert.equal(off.consent, null);
  assert.deepEqual(off.measurement, { exempt_analytics: true, respect_gpc: false, validity_days: 180 });
});

test('strict exempt measurement: marked events and visitors without analytics consent keep only page views, clicks and scroll depth, narrowed', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `strict-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, p.id);
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.61 Safari/537.36';
  const post = (batch: unknown[], extra: Record<string, unknown> = {}) =>
    new Client(h.base, { origin: 'https://shop.example.com', 'user-agent': ua }).req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: nowIso(), batch, ...extra });
  const props = async (id: string) => (await h.owner.query('SELECT props FROM events WHERE id = $1', [id])).rows[0]?.props;
  const pv = (over: Record<string, unknown> = {}) => ev({ distinct_id: `anon-${randomUUID()}`, props: {
    url: 'https://shop.example.com/p?id=1&utm_source=news#/x?gclid=9', referrer: 'https://news.example/a?id=2', utm_campaign: 'xmas', browser_version: '200.1.2', ...over } });

  // 1. No banner, exempt off: the mark alone narrows (a strict SDK), unmarked events are kept as sent.
  const marked = pv({ $strict: true }), loose = pv(), custom = ev({ event: 'signup', props: { $strict: true } });
  assert.deepEqual(accepted(await post([marked, loose, custom])), [2, 0, 1], 'a marked custom event is refused');
  assert.deepEqual(await props(marked.id), {
    url: 'https://shop.example.com/p?id=1', referrer: 'https://news.example/', browser: 'Chrome', browser_version: '200', os: 'macOS', os_version: '14', $strict: true,
  }, 'versions sent by the client are cut too');
  const l = await props(loose.id);
  assert.equal(l.utm_campaign, 'xmas');
  assert.equal(l.browser_version, '200.1.2');
  assert.equal(l.os_version, '14.5.1');

  // 2. Banner with exempt measurement: every event of a visitor who has not accepted analytics is strict, whatever the client claims.
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at)
    VALUES ($1, $2, 1, '[{"key":"analytics","required":false}]', '{"exempt_analytics":true}', now())`, [p.id, A.orgId]);
  const { IngestService } = await import('../ingest/ingest.service.js');
  h.app.get(IngestService).invalidate(p.id);
  const cid = `c_${randomUUID()}`, claim = { id: cid, version: 1, categories: { analytics: true } };
  const unmarked = pv({ $strict: false }), err = ev({ event: '$error', props: { message: 'x' } }), scroll = ev({ event: '$scroll_depth', props: { depth: 50 } });
  assert.deepEqual(accepted(await post([unmarked, err, scroll], { consent: claim })), [2, 0, 1], 'a claim without a consent log is not consent');
  assert.equal((await props(unmarked.id)).$strict, true);
  assert.equal((await props(unmarked.id)).utm_campaign, undefined);
  assert.equal((await props(scroll.id)).depth, 50);
  // Refused in the banner: still strict.
  await sdk().req('POST', '/i/v1/consent', { api_key: p.publicKey, consent_id: cid, policy_version: 1, choices: { analytics: false }, source: 'banner' });
  const refused = ev({ event: 'purchase' });
  assert.deepEqual(accepted(await post([refused], { consent: claim })), [0, 0, 1]);
  // Accepted: the full measurement, untouched (and a stale mark still narrows: it can only take away).
  await sdk().req('POST', '/i/v1/consent', { api_key: p.publicKey, consent_id: cid, policy_version: 1, choices: { analytics: true }, source: 'banner' });
  const full = pv(), buy = ev({ event: 'purchase' }), stale = pv({ $strict: true });
  assert.deepEqual(accepted(await post([full, buy, stale], { consent: claim })), [3, 0, 0]);
  assert.equal((await props(full.id)).utm_campaign, 'xmas');
  assert.equal((await props(full.id)).$strict, undefined);
  assert.equal((await props(stale.id)).utm_campaign, undefined);
  // Analytics accepted but personalization too: an identified event marked strict is refused (strict is anonymous).
  const who = pv({ $strict: true });
  assert.deepEqual(accepted(await post([{ ...who, identified: true, distinct_id: 'user-9' }], { consent: claim })), [0, 0, 1]);

  // 3. Banner switched off, exempt measurement still on: nobody can have accepted, so the client's claim is not enough.
  await h.owner.query(`INSERT INTO consent_configs (project_id, organization_id, version, categories, settings, published_at)
    VALUES ($1, $2, 2, '[]', '{"enabled":false,"exempt_analytics":true}', now())`, [p.id, A.orgId]);
  h.app.get(IngestService).invalidate(p.id);
  const off = pv(), offBuy = ev({ event: 'purchase' });
  assert.deepEqual(accepted(await post([off, offBuy], { consent: { categories: { analytics: true } } })), [1, 0, 1]);
  assert.equal((await props(off.id)).$strict, true);

  // 4. The operator's own server declares a sale: nothing was read on a visitor's device, so it is kept as it is. The same event with a
  // trace of the device (session, page, platform) or a consent field comes from a visitor.
  await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { allowedAppIds: ['com.shop.backend'] });
  const server = (batch: unknown[], extra: Record<string, unknown> = {}) =>
    new Client(h.base, { 'x-app-id': 'com.shop.backend' }).req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: nowIso(), batch, ...extra });
  const paid = ev({ event: 'invoice_paid', distinct_id: 'customer-42', props: { amount: 49, currency: 'EUR' } });
  assert.deepEqual(accepted(await server([paid])), [1, 0, 0]);
  assert.equal((await props(paid.id)).amount, 49);
  assert.equal((await props(paid.id)).$strict, undefined);
  const traces = [ev({ event: 'invoice_paid', session_id: randomUUID() }), ev({ event: 'invoice_paid', props: { platform: 'android' } }), ev({ event: 'invoice_paid', props: { url: 'https://shop.example.com/' } })];
  assert.deepEqual(accepted(await server(traces)), [0, 0, 3]);
  assert.deepEqual(accepted(await server([ev({ event: 'invoice_paid' })], { consent: { categories: {} } })), [0, 0, 1]);
});

test('project settings apply to the ingestion at once: an origin just added is accepted, a removed one is refused', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `origins-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  const status = async (origin: string) => (await new Client(h.base, { origin }).req('GET', `/i/v1/config?key=${p.publicKey}`)).status;
  assert.equal(await status('https://new.example.com'), 403); // the project is in the cache from here on
  assert.equal(await status('https://shop.example.com'), 200);
  assert.equal((await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { allowedOrigins: ['https://new.example.com'], replaySampleRate: 0.2 })).status, 200);
  assert.equal(await status('https://new.example.com'), 200);
  assert.equal(await status('https://shop.example.com'), 403);
  const cfg = (await new Client(h.base, { origin: 'https://new.example.com' }).req('GET', `/i/v1/config?key=${p.publicKey}`)).json;
  assert.equal(cfg.replay.sample_rate, 0.2);
});

test('a first-party proxy forwards no Origin on GETs: config and flag definitions are served on the Referer, the allowed list still applies', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `proxy-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, p.id);
  const proxied = new Client(h.base);
  for (const path of ['/i/v1/config', '/i/v1/flags/definitions']) {
    const url = `${path}?key=${p.publicKey}`;
    assert.equal((await proxied.req('GET', url, undefined, { referer: 'https://shop.example.com/cart?x=1' })).status, 200, `${path} with the page as Referer`);
    assert.equal((await proxied.req('GET', url, undefined, { referer: 'https://evil.example.net/' })).status, 403, `${path} with another page`);
    assert.equal((await proxied.req('GET', url)).status, 403, `${path} with neither header`);
    assert.equal((await proxied.req('GET', url, undefined, { origin: 'https://evil.example.net', referer: 'https://shop.example.com/' })).status, 403, `${path}: Origin wins over Referer`);
  }
});

test('rotating the public key with no overlap revokes the old key at once, the 30 s project cache included', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: `rotate-${randomUUID()}`, allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, p.id);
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

test('consent receipts: a withdrawal is always recorded and never grants, policy_version must fit an int (were a stored grant and a 500)', async () => {
  const rec = (over: object) => sdk().req('POST', '/i/v1/consent', { api_key: open.publicKey, consent_id: `c_${randomUUID()}`, policy_version: 1, choices: { analytics: false }, source: 'banner', ...over });
  const stored = async (id: string) => (await h.owner.query('SELECT choices, source FROM consent_logs WHERE consent_id = $1 ORDER BY ts DESC, id DESC LIMIT 1', [id])).rows[0];
  // No earlier grant for this id: a grant in a withdrawal is recorded as refused, not rejected (the SDKs also send "necessary": true).
  const fresh = `c_${randomUUID()}`;
  assert.equal((await rec({ consent_id: fresh, source: 'withdraw', choices: { necessary: true, analytics: true, replay: true } })).status, 202);
  assert.deepEqual((await stored(fresh)).choices, { necessary: true, analytics: false, replay: false });
  assert.equal((await rec({ source: 'withdraw', choices: { analytics: false } })).status, 202);
  assert.equal((await rec({ source: 'withdraw', choices: {} })).status, 202, 'withdrawing everything');
  assert.equal((await rec({ source: 'withdraw', choices: { necessary: true } })).status, 202, 'what both SDKs send for a full refusal');
  assert.equal((await rec({ source: 'withdraw', choices: { ads: false } })).status, 400, 'unknown category');
  assert.equal((await rec({ source: 'banner', choices: { analytics: true } })).status, 202, 'a banner receipt may grant');
  // Partial withdrawal: what the previous receipt granted stays, the rest is off, and a grant it did not have is not added.
  const id = `c_${randomUUID()}`;
  assert.equal((await rec({ consent_id: id, choices: { necessary: true, analytics: true, replay: true } })).status, 202);
  assert.equal((await rec({ consent_id: id, source: 'withdraw', choices: { necessary: true, analytics: true, replay: false, marketing: true } })).status, 202);
  assert.deepEqual(await stored(id), { choices: { necessary: true, analytics: true, replay: false, marketing: false }, source: 'withdraw' });
  for (const v of [2147483648, 99999999999, -1, 1.5, '1', null]) assert.equal((await rec({ policy_version: v })).status, 400, String(v));
  assert.equal((await rec({ policy_version: 2147483647 })).status, 202, 'the largest int');
  assert.equal((await rec({ policy_version: 0 })).status, 202);
});

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const accepted = (r: { json: { accepted: number; duplicates: number; rejected: number } }) => [r.json.accepted, r.json.duplicates, r.json.rejected];

test('identified events need personalization consent: $identify without the flag, and any event carrying identified: true', async () => {
  const consentId = `c_${randomUUID()}`;
  const claim = { id: consentId, version: 1, categories: { personalization: true, analytics: true } };
  const evs = [
    ev({ event: '$identify', distinct_id: 'user-a', anonymous_id: 'anon-a', traits: { plan: 'free' } }), // no `identified: true`: a $identify is identified by its name
    ev({ event: 'purchase', distinct_id: 'user-a', identified: true }),
    ev({ event: 'purchase', distinct_id: 'anon-a' }), // anonymous: never needs consent
    ev({ event: 'purchase', distinct_id: 'anon-a', identified: false }),
  ];
  const batch = () => evs;
  // No claim at all, a claim without a log behind it, a claim the log contradicts: only the two anonymous events are stored (once).
  assert.deepEqual(accepted(await send(managed.publicKey, batch())), [2, 0, 2], 'no consent');
  assert.deepEqual(accepted(await send(managed.publicKey, batch(), { consent: claim })), [0, 2, 2], 'claim without a consent log');
  await sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: consentId, policy_version: 1, choices: { analytics: true, personalization: false }, source: 'banner' });
  assert.deepEqual(accepted(await send(managed.publicKey, batch(), { consent: claim })), [0, 2, 2], 'the log says no (the two anonymous ones are now duplicates)');
  assert.equal((await h.owner.query(`SELECT count(*)::int n FROM persons WHERE project_id = $1 AND distinct_id = 'user-a'`, [managed.id])).rows[0].n, 0, 'no person, no identity link');
  assert.equal((await h.owner.query(`SELECT count(*)::int n FROM identity_links WHERE project_id = $1 AND anonymous_id = 'anon-a'`, [managed.id])).rows[0].n, 0);
  // Consent given: the identified ones go through.
  await sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: consentId, policy_version: 1, choices: { analytics: true, personalization: true }, source: 'banner' });
  const yes = await send(managed.publicKey, batch(), { consent: claim });
  assert.deepEqual(accepted(yes), [2, 2, 0]);
  assert.equal((await h.owner.query(`SELECT traits FROM persons WHERE project_id = $1 AND distinct_id = 'user-a'`, [managed.id])).rows[0].traits.plan, 'free');
  assert.equal((await h.owner.query(`SELECT distinct_id FROM identity_links WHERE project_id = $1 AND anonymous_id = 'anon-a'`, [managed.id])).rows[0].distinct_id, 'user-a');
});

test('an event dated in the future and sent twice is stored once (its clamped timestamp differs on every retry)', async () => {
  const sid = `ses_${randomUUID()}`;
  const e = ev({ ts: new Date(Date.now() + 7_200_000).toISOString(), event: '$error', session_id: sid, distinct_id: 'future-user', props: { type: 'FutureError', message: 'from the future' } });
  const first = await send(open.publicKey, [e]);
  assert.deepEqual(accepted(first), [1, 0, 0]);
  await new Promise((r) => setTimeout(r, 15)); // another `now`: the clamped timestamp is not the same
  assert.deepEqual(accepted(await send(open.publicKey, [e])), [0, 1, 0]);
  assert.deepEqual(accepted(await send(open.publicKey, [e, e])), [0, 2, 0], 'also twice in one batch');
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE id = $1', [e.id])).rows[0].n, 1);
  assert.equal((await h.owner.query('SELECT error_count FROM sessions WHERE project_id = $1 AND id = $2', [open.id, sid])).rows[0].error_count, 1);
  assert.equal(Number((await h.owner.query(`SELECT count FROM issues WHERE project_id = $1 AND title = 'FutureError: from the future'`, [open.id])).rows[0].count), 1);
  // Not clamped (a past timestamp): the ordinary (ts, id) key does the job, also in the other order of arrival.
  const past = ev({ ts: ago(3_600_000) });
  assert.deepEqual([accepted(await send(open.publicKey, [past])), accepted(await send(open.publicKey, [past]))], [[1, 0, 0], [0, 1, 0]]);
  // A future event whose id was already stored with its real (past) timestamp is a duplicate too: same id, same distinct id.
  const stored = ev({ ts: ago(60_000), distinct_id: 'future-user' });
  await send(open.publicKey, [stored]);
  assert.deepEqual(accepted(await send(open.publicKey, [{ ...stored, ts: new Date(Date.now() + 7_200_000).toISOString() }])), [0, 1, 0]);
});

test('sessions merge whatever the order the batches arrive in: earliest page view is the entry, extremes are kept, duration follows', async () => {
  const T0 = Date.now() - 3_600_000;
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
  const page = (sid: string, min: number, url: string, did = 'merge-user') => ev({ ts: at(min), session_id: sid, distinct_id: did, props: { url, platform: 'web' } });
  const row = async (sid: string) => (await h.owner.query('SELECT started_at, ended_at, duration_ms, entry_url, distinct_id FROM sessions WHERE project_id = $1 AND id = $2', [open.id, sid])).rows[0];

  // Recent batch first, then an older one: the older one moves the start back and brings the entry page.
  const a = `ses_${randomUUID()}`;
  await send(open.publicKey, [page(a, 10, '/second'), ev({ ts: at(20), session_id: a, distinct_id: 'u-late' })]);
  let s = await row(a);
  assert.equal(s.entry_url, '/second');
  assert.equal(s.duration_ms, 10 * 60_000);
  await send(open.publicKey, [page(a, 0, '/first'), ev({ ts: at(5), session_id: a, distinct_id: 'u-early' })]);
  s = await row(a);
  assert.equal(s.entry_url, '/first', 'the earlier page view becomes the entry');
  assert.equal(new Date(s.started_at).toISOString(), at(0));
  assert.equal(new Date(s.ended_at).toISOString(), at(20));
  assert.equal(s.duration_ms, 20 * 60_000);
  assert.equal(s.distinct_id, 'u-late', 'the identity of the last event stays');

  // Older first, then a later batch: start and entry stay, the end moves.
  const b = `ses_${randomUUID()}`;
  await send(open.publicKey, [page(b, 0, '/landing')]);
  await send(open.publicKey, [page(b, 15, '/next'), ev({ ts: at(30), session_id: b, distinct_id: 'u-last' })]);
  s = await row(b);
  assert.equal(s.entry_url, '/landing');
  assert.equal(new Date(s.started_at).toISOString(), at(0));
  assert.equal(new Date(s.ended_at).toISOString(), at(30));
  assert.equal(s.duration_ms, 30 * 60_000);
  assert.equal(s.distinct_id, 'u-last');

  // An older batch without any page view does not erase the entry; one with a page view older than the stored entry replaces it.
  await send(open.publicKey, [ev({ ts: at(-5), session_id: b })]);
  s = await row(b);
  assert.equal(s.entry_url, '/landing');
  assert.equal(new Date(s.started_at).toISOString(), at(-5));
  assert.equal(s.duration_ms, 35 * 60_000);

  // Same batch, shuffled: the result is the same as in order.
  const c = `ses_${randomUUID()}`;
  await send(open.publicKey, [page(c, 12, '/c2'), page(c, 0, '/c0'), page(c, 6, '/c1')]);
  s = await row(c);
  assert.equal(s.entry_url, '/c0');
  assert.equal(s.duration_ms, 12 * 60_000);
});

test('two $identify of one person merge their traits, in the same batch and across batches; the first link of an anonymous id wins', async () => {
  const consentId = `c_${randomUUID()}`;
  await sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: consentId, policy_version: 1, choices: { personalization: true }, source: 'banner' });
  const consent = { id: consentId, version: 1, categories: { personalization: true } };
  const did = `user-${randomUUID()}`;
  const anon = `anon-${randomUUID()}`;
  const identify = (traits: object, extra: object = {}) => ev({ event: '$identify', distinct_id: did, anonymous_id: anon, identified: true, traits, ...extra });
  const traits = async () => (await h.owner.query('SELECT traits, first_seen, last_seen FROM persons WHERE project_id = $1 AND distinct_id = $2', [managed.id, did])).rows[0];
  assert.deepEqual(accepted(await send(managed.publicKey, [identify({ plan: 'free', seats: 1 }, { ts: ago(120_000) }), identify({ seats: 5, team: 'a' }, { ts: ago(60_000) })], { consent })), [2, 0, 0]);
  let p = await traits();
  assert.deepEqual(p.traits, { plan: 'free', seats: 5, team: 'a' }, 'same batch: arrival order, the later key wins');
  assert.deepEqual(accepted(await send(managed.publicKey, [identify({ plan: 'pro', extra: true })], { consent })), [1, 0, 0]);
  p = await traits();
  assert.deepEqual(p.traits, { plan: 'pro', seats: 5, team: 'a', extra: true }, 'across batches: merged, keys of the new batch win');
  assert.ok(new Date(p.last_seen) >= new Date(p.first_seen));
  // Another distinct id claiming the same anonymous id does not steal the link.
  const thief = `thief-${randomUUID()}`;
  await send(managed.publicKey, [ev({ event: '$identify', distinct_id: thief, anonymous_id: anon, identified: true, traits: {} })], { consent });
  const links = (await h.owner.query('SELECT distinct_id FROM identity_links WHERE project_id = $1 AND anonymous_id = $2', [managed.id, anon])).rows;
  assert.deepEqual(links.map((l) => l.distinct_id), [did]);
});

test('deleting a project stops its public key at once, the 30 s project cache included', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: 'to-delete', allowedOrigins: ['https://shop.example.com'] })).json;
  await dropConsent(h, p.id);
  assert.equal((await send(p.publicKey, [ev()])).status, 202, 'the key works and is now cached');
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p.id}`)).status, 204);
  assert.equal((await send(p.publicKey, [ev()])).status, 401, 'events');
  assert.equal((await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).status, 401, 'config');
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM events WHERE project_id = $1', [p.id])).rows[0].n, 0, 'nothing stored after the deletion');
});

test('sent_at corrects a client clock that is off; a correct clock keeps its timestamps; a retry is stored once', async () => {
  const at = (ms: number) => new Date(ms).toISOString();
  const now = Date.now();
  const ahead = ev({ ts: at(now + 3 * 3_600_000 - 4000), session_id: `ses_${randomUUID()}` }); // client clock 3 h ahead, event made 4 s before sending
  const r = await send(open.publicKey, [ahead], { sent_at: at(now + 3 * 3_600_000) });
  assert.deepEqual(r.json, { accepted: 1, duplicates: 0, rejected: 0 });
  const stored = (await h.owner.query('SELECT ts FROM events WHERE id = $1', [ahead.id])).rows[0].ts as Date;
  assert.ok(Math.abs(stored.getTime() - (now - 4000)) < 5000, `stored ${stored.toISOString()}`);
  // The same batch sent again a bit later (another sent_at): one event.
  const again = await send(open.publicKey, [ahead], { sent_at: at(Date.now() + 3 * 3_600_000 + 1500) });
  assert.deepEqual(again.json, { accepted: 0, duplicates: 1, rejected: 0 });
  // Correct clock, or a slow one (a retried batch keeps its old sent_at): ts untouched.
  for (const sent_at of [at(now), at(now - 3 * 3_600_000)]) {
    const fine = ev({ ts: at(now - 60_000) });
    await send(open.publicKey, [fine], { sent_at });
    assert.equal(((await h.owner.query('SELECT ts FROM events WHERE id = $1', [fine.id])).rows[0].ts as Date).getTime(), now - 60_000);
  }
  // A ts without a zone is UTC.
  const bare = ev({ ts: '2026-10-20T10:12:03' });
  await send(open.publicKey, [bare], { sent_at: '' });
  assert.equal(((await h.owner.query('SELECT ts FROM events WHERE id = $1', [bare.id])).rows[0].ts as Date).toISOString(), '2026-10-20T10:12:03.000Z');
});

test('consent receipts: an identical repeat is answered with the same id and stored once; a withdrawal or another consent id is stored', async () => {
  const id = `c_${randomUUID()}`;
  const rec = (over: Record<string, unknown> = {}) => sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: id, policy_version: 1, choices: { replay: true }, source: 'banner', ...over });
  const first = await rec();
  assert.equal(first.status, 202, first.text);
  const again = await rec();
  assert.equal(again.status, 202);
  assert.deepEqual(again.json, first.json, 'the client gets the same answer');
  const count = async (cid: string) => (await h.owner.query('SELECT count(*)::int n FROM consent_logs WHERE project_id = $1 AND consent_id = $2', [managed.id, cid])).rows[0].n;
  assert.equal(await count(id), 1);
  assert.equal((await rec({ source: 'withdraw', choices: { replay: false } })).status, 202);
  assert.equal(await count(id), 2, 'the withdrawal is stored');
  assert.equal((await rec({ consent_id: `c_${randomUUID()}` })).status, 202);
  // the stored withdrawal is what the replay check reads
  const chunk = gzipSync(Buffer.from(JSON.stringify({ distinct_id: 'anon_1', consent: { id, categories: { replay: true } }, first_ts: Date.now() - 1000, last_ts: Date.now(), events: [{ type: 4 }] })));
  const up = await sdk().req('POST', `/i/v1/replay/ses_${randomUUID()}/chunks?key=${managed.publicKey}&seq=1`, chunk, { 'content-type': 'text/plain' });
  assert.equal(up.status, 403, up.text);
  // granting again after the withdrawal is a new receipt, not a repeat of the first one
  assert.equal((await rec()).status, 202);
  assert.equal(await count(id), 3, 'grant, withdrawal and the second grant are all stored');
  const rows = (await h.owner.query('SELECT source FROM consent_logs WHERE project_id = $1 AND consent_id = $2 ORDER BY ts', [managed.id, id])).rows.map((x: { source: string }) => x.source);
  assert.deepEqual(rows, ['banner', 'withdraw', 'banner']);
});

test('consent receipts are rate limited per IP: a burst is cut with a 429', async () => {
  const rec = () => sdk().req('POST', '/i/v1/consent', { api_key: open.publicKey, consent_id: `c_${randomUUID()}`, policy_version: 1, choices: { analytics: false }, source: 'banner' });
  const t0 = Date.now();
  const codes = (await Promise.all(Array.from({ length: 160 }, rec))).map((r) => r.status); // together, so a slow machine cannot refill the bucket meanwhile
  const seconds = (Date.now() - t0) / 1000;
  const ok = codes.filter((c) => c === 202).length;
  assert.ok(codes.slice(0, 50).every((c) => c === 202), 'a visitor (or an office behind one IP) is not cut early');
  assert.ok(ok <= 100 + 20 * (seconds + 1), `burst of 100 then 20 a second: ${ok} accepted in ${seconds} s`); // earlier tests of this file already drew from the same IP bucket
  assert.ok(codes.includes(429), 'a flood from one IP is cut');
});

test('consent receipts: concurrent withdrawals of one grant store one row (one receipt of a consent id at a time, on the database)', async () => {
  await new Promise((r) => setTimeout(r, 5000)); // the per-IP bucket of this client refills after the tests above
  const id = `c_${randomUUID()}`;
  const rec = (over: Record<string, unknown> = {}) => sdk().req('POST', '/i/v1/consent', { api_key: managed.publicKey, consent_id: id, policy_version: 1, choices: { replay: true }, source: 'banner', ...over });
  const count = async () => (await h.owner.query('SELECT count(*)::int n FROM consent_logs WHERE project_id = $1 AND consent_id = $2', [managed.id, id])).rows[0].n;
  assert.equal((await rec()).status, 202);
  // 40 identical withdrawals at once: each one is checked against the newest row once the previous one is stored
  const same = await Promise.all(Array.from({ length: 40 }, () => rec({ source: 'withdraw', choices: { necessary: true, replay: false } })));
  assert.deepEqual([...new Set(same.map((r) => r.status))], [202]);
  assert.equal(new Set(same.map((r) => JSON.stringify(r.json))).size, 1, 'all answered with the same row');
  assert.equal(await count(), 2, 'the grant and one withdrawal');
  // 20 more withdrawals that differ: none takes anything back, so they meet the budget of the consent id (a burst of 5)
  const other = await Promise.all(Array.from({ length: 20 }, (_, i) => rec({ source: 'withdraw', choices: { replay: false, analytics: i % 2 === 0 } })));
  assert.ok(other.every((r) => r.status === 202 || r.status === 429), other.map((r) => r.status).join());
  assert.ok((await count()) <= 2 + 5, String(await count()));
});

test('an id with a line break is refused for that event (events and flags)', async () => {
  const good = ev();
  const r = await send(open.publicKey, [ev({ distinct_id: 'a\nb' }), ev({ session_id: 'a' + String.fromCharCode(0x2028) + 'b' }), good]);
  assert.deepEqual(r.json, { accepted: 1, duplicates: 0, rejected: 2 });
  const f = await sdk().req('POST', '/i/v1/flags', { api_key: open.publicKey, distinct_id: 'a\nb' });
  assert.equal(f.status, 400);
});
