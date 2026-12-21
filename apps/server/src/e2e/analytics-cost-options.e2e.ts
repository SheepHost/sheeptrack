// Analysis options that set the size of a query or of its answer are bounded: out of range is a 400 with a reason, never a 500.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let pid: string;
const api = (p: string) => `/api/v1/projects/${pid}${p}`;

before(async () => {
  h = await start();
  A = await signup(h.base, 'cost-options');
  const r = await A.client.req('POST', '/api/v1/projects', { name: `cost-${randomUUID()}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  pid = r.json.id;
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), now() - interval '1 day', 'co_a', 'u1', 'prod', '{}'::jsonb)`,
    [pid, A.orgId]);
});
after(() => h?.close());

const steps = [{ event: 'co_a' }, { event: 'co_b' }];

test('funnel dropped list: offset 0 to 100 000, beyond (or past the integer range) a 400', async () => {
  for (const offset of [0, 100_000]) {
    const r = await A.client.req('POST', api('/analytics/funnel/dropped'), { steps, step: 2, offset });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.total, 1, `offset ${offset}: the total is still there`);
  }
  for (const offset of [100_001, 3_000_000_000, -1, 1.5]) {
    const r = await A.client.req('POST', api('/analytics/funnel/dropped'), { steps, step: 2, offset });
    assert.equal(r.status, 400, `offset ${offset}: ${r.text}`);
    assert.match(r.text, /offset/);
  }
});

test('correlation: minUsers 1 to 1 000 000, beyond a 400', async () => {
  for (const minUsers of [1, 1_000_000]) {
    assert.equal((await A.client.req('POST', api('/analytics/correlation'), { steps, minUsers })).status, 201, `minUsers ${minUsers}`);
  }
  for (const minUsers of [1_000_001, 3_000_000_000, 0]) {
    const r = await A.client.req('POST', api('/analytics/correlation'), { steps, minUsers });
    assert.equal(r.status, 400, `minUsers ${minUsers}: ${r.text}`);
    assert.match(r.text, /minUsers/);
  }
});

test('trends: one period returns at most 500 000 values (buckets x series x breakdown values)', async () => {
  const series = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String.fromCharCode(65 + i), event: 'co_a' }));
  const trend = (body: object) => A.client.req('POST', api('/analytics/trends'), body);
  // Hourly over 400 calendar days, today not finished: 9 577 to 9 600 buckets, an hour more or less with the clock changes. 5 series and 10 breakdown values (the default) stay under the limit (checked per period).
  const ok = await trend({ filters: { lastDays: 400 }, interval: 'hour', series: series(5), breakdown: { property: 'plan' } });
  assert.equal(ok.status, 201, ok.text);
  assert.ok(ok.json.buckets.length >= 399 * 24, `${ok.json.buckets.length} hourly buckets`);
  // 50 breakdown values: 2.4 million values, refused before any query with a reason the dashboard can show.
  const big = await trend({ filters: { lastDays: 400 }, interval: 'hour', series: series(5), breakdown: { property: 'plan', limit: 50 } });
  assert.equal(big.status, 400, big.text);
  assert.match(big.json.message, /Too many values/);
  // The same request by day is small.
  assert.equal((await trend({ filters: { lastDays: 400 }, interval: 'day', series: series(5), breakdown: { property: 'plan', limit: 50 } })).status, 201);
  // Just under and just over the limit (the bucket count is the span in hours plus 2, for a period cut mid-bucket).
  const at = (hours: number, limit: number) => trend({
    filters: { dateFrom: new Date(Date.UTC(2026, 0, 1)).toISOString(), dateTo: new Date(Date.UTC(2026, 0, 1) + hours * 3600_000).toISOString() },
    interval: 'hour', series: series(5), breakdown: { property: 'plan', limit },
  });
  // 5 series x 50 values = 250 pairs: at most 2 000 buckets each, i.e. a span under 1 999 hours.
  assert.equal((await at(1998, 50)).status, 201, '1 998 h: 2 000 buckets x 250 = 500 000');
  assert.equal((await at(1999, 50)).status, 400, '1 999 h: 2 001 buckets x 250 > 500 000');
});

test('integer options past the integer range of their column are a 400, not a 500', async () => {
  assert.equal((await A.client.req('GET', api('/sessions?durationMin=2147483647'))).status, 200);
  for (const q of [`durationMin=3000000000`, `durationMax=3000000000`]) {
    const r = await A.client.req('GET', api(`/sessions?${q}`));
    assert.equal(r.status, 400, `${q}: ${r.text}`);
  }
  const r = await A.client.req('GET', api(`/consent/logs?policyVersion=3000000000`));
  assert.equal(r.status, 400, r.text);
  const c = await A.client.req('POST', api('/cohorts'), { name: `c-${randomUUID()}`, kind: 'static', distinctIds: ['u1'] });
  assert.equal(c.status, 201, c.text);
  assert.equal((await A.client.req('GET', api(`/cohorts/${c.json.id}/members?offset=0`))).status, 200);
  const m = await A.client.req('GET', api(`/cohorts/${c.json.id}/members?offset=3000000000`));
  assert.equal(m.status, 400, m.text);
  // Writes: the replay quota of a project and the history version of a flag rollback.
  assert.equal((await A.client.req('PATCH', api(''), { replayQuotaMonth: 2_147_483_647 })).status, 200);
  assert.equal((await A.client.req('PATCH', api(''), { replayQuotaMonth: 3_000_000_000 })).status, 400);
  const f = await A.client.req('POST', api('/flags'), { key: `f-${randomUUID().slice(0, 8)}`, active: true, rolloutPercent: 100 });
  assert.equal(f.status, 201, f.text);
  assert.equal((await A.client.req('POST', api(`/flags/${f.json.id}/rollback`), { version: 3_000_000_000 })).status, 400);
});
