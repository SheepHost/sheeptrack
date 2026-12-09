// Advanced audit log (module audit_log_advanced): 402 without the module, filters, stable paging, streamed export, retention.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>; // has the module
let N: Awaited<ReturnType<typeof signup>>; // does not
let B: Awaited<ReturnType<typeof signup>>; // another organization with the module
const denied = new Set<string>();
const broken = new Set<string>();
const url = (orgId: string, p: string) => `/api/v1/organizations/${orgId}/audit${p}`;
const DAY = 86_400_000;

before(async () => {
  h = await start();
  await grantModules(h, (orgId, key) => {
    if (broken.has(orgId)) throw new Error('billing down');
    return !denied.has(`${orgId}:${key}`);
  });
  A = await signup(h.base, 'aud-a'); N = await signup(h.base, 'aud-n'); B = await signup(h.base, 'aud-b');
  denied.add(`${N.orgId}:audit_log_advanced`);
});
after(() => h?.close());

/** n rows of one action, one second apart, newest at `start`. */
const seed = (orgId: string, action: string, n: number, opts: { target?: string; actor?: string; start?: Date; stepMs?: number } = {}) => h.owner.query(
  `INSERT INTO audit_log (organization_id, actor, action, target, metadata, ts)
   SELECT $1, $2, $3, $4 || '-' || g, jsonb_build_object('n', g), $5::timestamptz - (g * $6::int) * interval '1 millisecond' FROM generate_series(1, $7::int) g`,
  [orgId, opts.actor ?? 'user:seed', action, opts.target ?? 'row', (opts.start ?? new Date()).toISOString(), opts.stepMs ?? 1000, n]);
const count = async (orgId: string, action: string) => Number((await h.owner.query('SELECT count(*) AS c FROM audit_log WHERE organization_id = $1 AND action = $2', [orgId, action])).rows[0].c);

test('without the module: base log free, the advanced routes answer 402; a viewer and a stranger are refused', async () => {
  assert.equal((await N.client.req('GET', url(N.orgId, ''))).status, 200);
  for (const p of ['/search', '/export', '/retention']) {
    const r = await N.client.req('GET', url(N.orgId, p));
    assert.equal(r.status, 402, `${p} ${r.text}`);
    assert.equal(r.json.module, 'audit_log_advanced');
  }
  const V = await signup(h.base, 'aud-viewer');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  for (const p of ['/search', '/export', '/retention']) assert.equal((await V.client.req('GET', url(A.orgId, p))).status, 403, p);
  for (const p of ['/search', '/export', '/retention']) assert.ok([403, 404].includes((await B.client.req('GET', url(A.orgId, p))).status), p);
  const mods = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(mods.json.modules.audit_log_advanced, true);
  assert.equal(mods.json.info.audit_log_advanced.implemented, true);
  assert.equal((await N.client.req('GET', `/api/v1/organizations/${N.orgId}/modules`)).json.modules.audit_log_advanced, false);
});

test('search: every filter, combined, and a literal % or _ is not a wildcard', async () => {
  await seed(A.orgId, 'flt.alpha', 3, { actor: 'user:alice', target: 'Billing Page' });
  await seed(A.orgId, 'flt.beta', 2, { actor: 'api_key:k1', target: '100%_sure' });
  await seed(A.orgId, 'other.thing', 1, { actor: 'user:alice', target: '100xxsure' });
  const q = async (qs: string) => { const r = await A.client.req('GET', url(A.orgId, `/search?${qs}`)); assert.equal(r.status, 200, r.text); return r.json as { items: { action: string; actor: string; target: string; ts: string }[]; nextCursor: string | null }; };
  assert.equal((await q('action=flt.alpha')).items.length, 3);
  assert.equal((await q('action=flt.*')).items.length, 5, 'prefix');
  assert.equal((await q('action=flt.al')).items.length, 0, 'exact is exact');
  assert.equal((await q('actor=user:alice&action=flt.*')).items.length, 3);
  assert.equal((await q('target=Billing Page-2&action=flt.*')).items.length, 1, 'exact target');
  assert.equal((await q('target=Billing Page&action=flt.*')).items.length, 0, 'exact is not a substring');
  assert.equal((await q('q=billing&action=flt.*')).items.length, 3, 'case-insensitive text in the target');
  assert.equal((await q('q=100%25_sure')).items.length, 2, 'the text is literal');
  assert.equal((await q('q=100%25')).items.length, 2);
  assert.equal((await q('q=_sure')).items.length, 2);
  assert.equal((await q('q=zzz-nothing')).items.length, 0);
  assert.equal((await q('action=')).items.length > 5, true, 'an empty filter is no filter');
  const page = await q('action=flt.*&limit=2');
  assert.equal(page.items.length, 2);
  assert.ok(page.nextCursor);
  assert.deepEqual(page.items.map((i) => i.ts), [...page.items.map((i) => i.ts)].sort().reverse(), 'newest first');
});

test('date range: from is inclusive, to is exclusive, and a reversed or malformed range is a 400', async () => {
  const base = new Date('2025-03-10T12:00:00.000Z');
  await seed(A.orgId, 'dt.range', 3, { start: new Date(base.getTime() + 1000), stepMs: 1000 }); // base+0s, -1s, -2s ... : base, base-1s, base-2s
  const n = async (qs: string) => (await A.client.req('GET', url(A.orgId, `/search?action=dt.range&${qs}`))).json.items.length as number;
  assert.equal(await n(`from=${base.toISOString()}`), 1, 'exactly at from: kept');
  assert.equal(await n(`to=${base.toISOString()}`), 2, 'exactly at to: left out');
  assert.equal(await n(`from=${new Date(base.getTime() - 2000).toISOString()}&to=${new Date(base.getTime() + 1).toISOString()}`), 3);
  assert.equal(await n('from=2025-03-10&to=2025-03-11'), 3, 'plain dates');
  for (const qs of [`from=${base.toISOString()}&to=${base.toISOString()}`, 'from=2025-03-11&to=2025-03-10', 'from=yesterday', 'to=2025-99-99', 'limit=0', 'limit=501', 'limit=abc', 'limit=-1', 'cursor=garbage', 'format=xml']) {
    const path = qs.startsWith('format') ? `/export?${qs}` : `/search?${qs}`;
    assert.equal((await A.client.req('GET', url(A.orgId, path))).status, 400, qs);
  }
  assert.equal((await A.client.req('GET', url(A.orgId, '/search?limit=500'))).status, 200);
  assert.equal((await A.client.req('GET', url(A.orgId, '/search?limit=1'))).status, 200);
});

test('paging: rows sharing the same instant are neither repeated nor skipped, and a full walk returns each row once', async () => {
  const same = new Date('2025-04-01T00:00:00.000Z');
  await seed(A.orgId, 'pg.same', 7, { start: same, stepMs: 0 });
  await seed(A.orgId, 'pg.many', 2500, { start: new Date('2025-05-01T00:00:00Z'), stepMs: 7 });
  for (const [action, total, size] of [['pg.same', 7, 2], ['pg.same', 7, 7], ['pg.same', 7, 1], ['pg.many', 2500, 500], ['pg.many', 2500, 499]] as const) {
    const seen: string[] = [];
    let cursor: string | null = null, pages = 0;
    do {
      const r = await A.client.req('GET', url(A.orgId, `/search?action=${action}&limit=${size}${cursor ? `&cursor=${cursor}` : ''}`));
      assert.equal(r.status, 200, r.text);
      seen.push(...r.json.items.map((i: { id: string }) => i.id));
      cursor = r.json.nextCursor; pages++;
      assert.ok(pages < 3000);
    } while (cursor);
    assert.equal(seen.length, total, `${action} by ${size}`);
    assert.equal(new Set(seen).size, total, `${action} by ${size}: no repeat`);
    assert.equal(pages, Math.ceil(total / size) , `${action} by ${size}: no empty last page`);
  }
});

const lines = (text: string) => text.split('\n').filter((l) => l !== '');

test('export: exactly one page, one past it, and empty; NDJSON and CSV agree', async () => {
  for (const n of [0, 1, 999, 1000, 1001, 2000]) {
    const action = `exp.n${n}`;
    await seed(A.orgId, action, n);
    const nd = await A.client.req('GET', url(A.orgId, `/export?format=ndjson&action=${action}`));
    assert.equal(nd.status, 200);
    assert.match(nd.headers.get('content-type') ?? '', /application\/x-ndjson/);
    assert.match(nd.headers.get('content-disposition') ?? '', /attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.ndjson"/);
    assert.match(nd.headers.get('cache-control') ?? '', /no-store/);
    const rows = lines(nd.text).map((l) => JSON.parse(l));
    assert.equal(rows.length, n, `ndjson ${n}`);
    assert.equal(new Set(rows.map((r) => r.id)).size, n);
    const csv = await A.client.req('GET', url(A.orgId, `/export?action=${action}`));
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    const csvLines = csv.text.split('\r\n').filter((l) => l !== '');
    assert.equal(csvLines.length, n + 1, `csv ${n} + header`);
    assert.equal(csvLines[0], 'id,ts,actor,action,target,metadata'); // fetch drops the BOM when decoding: its bytes are checked below
    if (n === 1) {
      const raw = new Uint8Array(await (await fetch(h.base + url(A.orgId, `/export?action=${action}`), { headers: { cookie: [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } })).arrayBuffer());
      assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
    }
    if (n > 1) assert.deepEqual(rows.map((r) => r.ts), [...rows.map((r) => r.ts)].sort().reverse(), 'newest first across pages');
  }
});

test('export: filters apply, hostile names are neutralised, accents and newlines survive, the export is audited', async () => {
  await h.owner.query(`INSERT INTO audit_log (organization_id, actor, action, target, metadata) VALUES
    ($1, 'user:x', 'exp.hostile', '=HYPERLINK("http://e.example","clic")', '{}'),
    ($1, 'user:x', 'exp.hostile', 'Équipe, "R&D"', '{"note":"é€"}'),
    ($1, 'user:x', 'exp.hostile', E'two\nlines', '{}'),
    ($1, 'user:y', 'exp.hostile', NULL, '{}')`, [A.orgId]);
  const csv = (await A.client.req('GET', url(A.orgId, '/export?action=exp.hostile'))).text;
  assert.ok(csv.includes(',"\'=HYPERLINK(""http://e.example"",""clic"")",'), csv);
  assert.ok(csv.includes('"Équipe, ""R&D"""'));
  assert.ok(csv.includes('"two\nlines"'));
  assert.ok(csv.includes('"{""note"":""é€""}"'));
  const only = lines((await A.client.req('GET', url(A.orgId, '/export?format=ndjson&action=exp.hostile&actor=user:y'))).text).map((l) => JSON.parse(l));
  assert.equal(only.length, 1);
  assert.equal(only[0].target, null);
  assert.equal(lines((await A.client.req('GET', url(A.orgId, '/export?format=ndjson&q=quipe'))).text).length, 1);
  assert.equal(lines((await A.client.req('GET', url(A.orgId, '/export?format=ndjson&action=exp.hostile&from=2999-01-01'))).text).length, 0);
  const log = (await A.client.req('GET', url(A.orgId, '?limit=1000'))).json as { action: string; target: string; metadata: { filters?: { action?: string } } }[];
  const recs = log.filter((e) => e.action === 'audit.export' && e.metadata.filters?.action === 'exp.hostile');
  assert.deepEqual(recs.map((e) => e.target).sort(), ['csv', 'ndjson', 'ndjson'], 'every export is recorded with its format and filters');
});

test('export: other organizations never leak in, and an organization without the module gets nothing', async () => {
  await seed(B.orgId, 'leak.check', 3);
  assert.equal(lines((await A.client.req('GET', url(A.orgId, '/export?format=ndjson&action=leak.check'))).text).length, 0);
  assert.equal(lines((await B.client.req('GET', url(B.orgId, '/export?format=ndjson&action=leak.check'))).text).length, 3);
  assert.equal((await A.client.req('GET', url(A.orgId, '/search?action=leak.check'))).json.items.length, 0);
});

test('export: one at a time per organization (429), then free again; a client that leaves does not wedge it', async () => {
  await seed(A.orgId, 'big.export', 60_000, { stepMs: 1 });
  const first = await fetch(h.base + url(A.orgId, '/export?format=ndjson&action=big.export'), { headers: { cookie: [...A.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } });
  assert.equal(first.status, 200);
  const reader = first.body!.getReader();
  await reader.read(); // one chunk, the rest stays queued by backpressure: the export is still running
  const second = await A.client.req('GET', url(A.orgId, '/export?format=ndjson&action=big.export'));
  assert.equal(second.status, 429, second.text);
  assert.equal(second.json.error, 'export_in_progress');
  assert.equal((await B.client.req('GET', url(B.orgId, '/export?format=ndjson&action=leak.check'))).status, 200, 'another organization is not held back');
  await reader.cancel();
  let ok = false;
  for (let i = 0; i < 50 && !ok; i++) { ok = (await A.client.req('GET', url(A.orgId, '/export?format=ndjson&action=exp.n1'))).status === 200; if (!ok) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(ok, 'the slot is released when the client leaves');
});

test('retention: the module keeps longer, an organization without it is cut to the base duration, a failed check cuts nothing', async () => {
  const { RetentionService } = await import('@sheeptrack/server/retention/retention.service.js');
  const { config } = await import('@sheeptrack/server/config.js');
  const retention = h.app.get(RetentionService, { strict: false });
  const R1 = await signup(h.base, 'aud-r1'), R2 = await signup(h.base, 'aud-r2'), R3 = await signup(h.base, 'aud-r3');
  denied.add(`${R2.orgId}:audit_log_advanced`);
  broken.add(R3.orgId);
  const base = config.auditLog.retentionDays, long = config.auditLog.advancedRetentionDays;
  assert.ok(base > 0 && long > base, 'defaults: 365 and 1825');
  const ages = [base - 2, base + 2, long - 2, long + 2]; // just inside and just outside each limit
  for (const o of [R1, R2, R3]) for (const d of ages) await seed(o.orgId, `ret.${d}`, 2, { start: new Date(Date.now() - d * DAY) });
  const left = async (o: { orgId: string }) => (await h.owner.query("SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE 'ret.%' GROUP BY 1", [o.orgId])).rows.map((r) => Number(r.action.slice(4))).sort((a, b) => a - b);
  await retention.purgeAuditLog();
  assert.deepEqual(await left(R1), [base - 2, base + 2, long - 2], 'module: only what is past the long duration goes');
  assert.deepEqual(await left(R2), [base - 2], 'no module: base duration');
  assert.deepEqual(await left(R3), ages.sort((a, b) => a - b), 'module check failed: nothing is deleted');
  assert.equal(await count(R1.orgId, `ret.${long + 2}`), 0);
  assert.equal(await count(R1.orgId, `ret.${base + 2}`), 2);
  // The retention endpoint says the same thing.
  assert.deepEqual((await R1.client.req('GET', url(R1.orgId, '/retention'))).json, { days: long, baseDays: base });
  broken.delete(R3.orgId);
  await retention.purgeAuditLog();
  assert.deepEqual(await left(R3), [base - 2, base + 2, long - 2], 'once the check works again, the same rules apply');
});
