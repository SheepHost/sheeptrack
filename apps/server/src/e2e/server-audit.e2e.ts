// Server audit regressions (projects, analytics, retention...) against the real stack.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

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
