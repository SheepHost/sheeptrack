// Server audit regressions (projects, analytics, retention...) against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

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
