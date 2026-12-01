// Server audit regressions of the ingestion front door, against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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
