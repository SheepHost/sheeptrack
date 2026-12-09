// Bad ids answer 404 (never 500), impossible dates 400, and the audit log and annotations page without losing rows that share a timestamp.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let pid: string;
let key: Client;

before(async () => {
  h = await start();
  A = await signup(h.base, 'hyg');
  pid = (await A.client.req('POST', '/api/v1/projects', { name: 'hyg' })).json.id;
  key = new Client(h.base, { authorization: `Bearer ${(await A.client.req('POST', `/api/v1/projects/${pid}/api-keys`, { name: 'rw', scopes: ['read', 'write'] })).json.secret}` });
});
after(() => h?.close());

const org = (p: string) => `/api/v1/organizations/${A.orgId}${p}`;
const proj = (p: string) => `/api/v1/projects/${pid}${p}`;
const BAD_IDS = ['not-a-uuid', '1', '00000000-0000-0000-0000-00000000000g', '%20', '0'.repeat(300)];

test('a path id that is not a UUID is a 404 on members, invitations and API keys (never a 500)', async () => {
  for (const id of BAD_IDS) {
    for (const [m, p] of [
      ['PATCH', org(`/members/${id}`)], ['DELETE', org(`/members/${id}`)],
      ['POST', org(`/invitations/${id}/resend`)], ['DELETE', org(`/invitations/${id}`)],
      ['POST', proj(`/api-keys/${id}/rotate`)], ['DELETE', proj(`/api-keys/${id}`)],
      ['PATCH', proj(`/members/${id}`)], ['DELETE', proj(`/members/${id}`)],
    ] as const) {
      const r = await A.client.req(m, p, m === 'DELETE' ? undefined : { role: 'viewer' });
      assert.equal(r.status, 404, `${m} ${p.slice(0, 90)} answered ${r.status}: ${r.text.slice(0, 120)}`);
    }
  }
  // A well-formed id that does not exist is still the ordinary 404.
  assert.equal((await A.client.req('DELETE', org(`/members/${randomUUID()}`))).status, 404);
});

test('a database uuid error that no controller checked is a 404 through the global filter', async () => {
  // Annotation ids are not checked by a pipe: Prisma gets the raw text.
  for (const m of ['PATCH', 'DELETE'] as const) {
    const r = await A.client.req(m, proj('/annotations/not-a-uuid'), m === 'PATCH' ? { text: 'x' } : undefined);
    assert.equal(r.status, 404, `${m} annotations answered ${r.status}: ${r.text.slice(0, 120)}`);
  }
});

test('TOTP enrolment is for sessions: an API key gets 403', async () => {
  const r = await key.req('POST', '/api/v1/auth/totp/enroll', {});
  assert.equal(r.status, 403, r.text);
});

test('sessions: a day that does not exist in from or to is a 400, real dates still work', async () => {
  for (const q of ['from=2026-02-31T00:00:00Z', 'to=2026-02-31T00:00:00Z', 'from=2026-02-31', 'from=2025-02-29', 'to=2026-04-31T23:59:59Z', 'from=2026-13-01']) {
    assert.equal((await key.req('GET', proj(`/sessions?${q}`))).status, 400, q);
  }
  for (const q of ['from=2026-02-28T00:00:00Z', 'to=2024-02-29', 'from=2026-01-01T00:00:00%2B02:00&to=2026-12-31T23:59:59.999Z', '']) {
    assert.equal((await key.req('GET', proj(`/sessions?${q}`))).status, 200, q);
  }
  // The other date filters agree with it.
  for (const p of ['/annotations?dateFrom=2026-02-31', '/issues?from=2026-02-31', '/flags?updatedAfter=2026-02-31T00:00:00Z']) {
    assert.equal((await key.req('GET', proj(p))).status, 400, p);
  }
});

test('audit log: rows with the same timestamp are neither skipped nor repeated, bad input is a 400', async () => {
  const same = '2026-11-01 10:00:00.123456+00';
  await h.owner.query(`INSERT INTO audit_log (organization_id, actor, action, ts) SELECT $1, 'system', 'tie.' || g, $2::timestamptz FROM generate_series(1, 7) g`, [A.orgId, same]);
  await h.owner.query(`INSERT INTO audit_log (organization_id, actor, action, ts) VALUES ($1, 'system', 'tie.older', '2026-10-01T00:00:00Z')`, [A.orgId]);
  const all = (await h.owner.query(`SELECT id FROM audit_log WHERE organization_id = $1 ORDER BY ts DESC, id DESC`, [A.orgId])).rows.map((r) => r.id as string);
  for (const limit of [1, 2, 3, 7]) {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r: Awaited<ReturnType<Client['req']>> = await A.client.req('GET', org(`/audit?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`));
      assert.equal(r.status, 200, r.text);
      assert.ok(r.json.length <= limit);
      seen.push(...r.json.map((e: { id: string }) => e.id));
      cursor = r.headers.get('x-next-cursor');
      assert.ok(++pages < 100);
    } while (cursor);
    assert.deepEqual(seen, all, `limit=${limit}`);
  }
  const exact = await A.client.req('GET', org(`/audit?limit=${all.length}`));
  assert.equal(exact.json.length, all.length);
  assert.equal(exact.headers.get('x-next-cursor'), null, 'a page that holds everything has no next page');
  assert.equal((await A.client.req('GET', org(`/audit?limit=${all.length - 1}`))).headers.get('x-next-cursor') !== null, true);

  for (const q of ['before=garbage', 'before=2026-02-31', 'cursor=x', 'cursor=!!!', `cursor=${Buffer.from('[1,2]').toString('base64url')}`, 'limit=0', 'limit=1001']) {
    assert.equal((await A.client.req('GET', org(`/audit?${q}`))).status, 400, q);
  }
  const old = await A.client.req('GET', org('/audit?before=2026-10-15T00:00:00Z'));
  assert.equal(old.status, 200);
  assert.deepEqual(old.json.map((e: { action: string }) => e.action), ['tie.older']);
  assert.ok(old.json[0].metadata && old.json[0].organizationId === A.orgId && typeof old.json[0].ts === 'string');
});

test('annotations: 1000 per page, a cursor announces the rest, notes sharing one ts are not lost', async () => {
  await h.owner.query(`INSERT INTO annotations (project_id, organization_id, ts, text) SELECT $1, $2, '2026-11-02T00:00:00Z'::timestamptz + (g / 400) * interval '1 second', 'n' || g FROM generate_series(1, 1001) g`, [pid, A.orgId]);
  const first = await A.client.req('GET', proj('/annotations'));
  assert.equal(first.status, 200);
  assert.equal(first.json.length, 1000);
  const cursor = first.headers.get('x-next-cursor');
  assert.ok(cursor, 'the 1001st note is announced');
  const second = await A.client.req('GET', proj(`/annotations?cursor=${cursor}`));
  assert.equal(second.status, 200);
  assert.equal(second.json.length, 1);
  assert.equal(second.headers.get('x-next-cursor'), null);
  const ids = new Set([...first.json, ...second.json].map((a: { id: string }) => a.id));
  assert.equal(ids.size, 1001, 'no repeat, no gap even where many notes share a ts');
  // Exactly one full page: no cursor.
  await h.owner.query(`DELETE FROM annotations WHERE project_id = $1 AND text = 'n1001'`, [pid]);
  assert.equal((await A.client.req('GET', proj('/annotations'))).headers.get('x-next-cursor'), null);
  assert.equal((await A.client.req('GET', proj('/annotations?cursor=garbage'))).status, 400);
});
