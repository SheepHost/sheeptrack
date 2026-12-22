// Product features against the real stack: flags admin, consent publish, issues, source maps (via the CLI), sessions, share links.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { SourceMapGenerator } from 'source-map';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let M: Awaited<ReturnType<typeof signup>>; // member of A's organization
let p: { id: string; publicKey: string };
const base = () => `/api/v1/projects/${p.id}`;
const sdk = () => new Client(h.base);
const post = (events: object[]) => sdk().req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: '', batch: events });
const ev = (event: string, session_id: string, props: object = {}, extra: object = {}) =>
  ({ id: uuid7(), event, ts: new Date().toISOString(), distinct_id: 'u1', session_id, props, ...extra });

before(async () => {
  h = await start();
  A = await signup(h.base, 'prod-a');
  M = await signup(h.base, 'prod-m');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [M.userId, A.orgId]);
  p = (await A.client.req('POST', '/api/v1/projects', { name: 'product' })).json;
});
after(() => h?.close());

test('flags: member cannot touch prod, regex refused, server_only, toggle propagates, rollback, history', async () => {
  const forbidden = await M.client.req('POST', `${base()}/flags`, { key: 'f1', environment: 'prod' });
  assert.equal(forbidden.status, 403);
  assert.equal((await M.client.req('POST', `${base()}/flags`, { key: 'f1', environment: 'dev' })).status, 201, 'members edit dev');

  const bad = await A.client.req('POST', `${base()}/flags`, { key: 'evil', filters: [{ conditions: [{ property: 'email', operator: 'regex', value: '(a+)+$' }] }] });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /unsafe regex/);

  const created = await A.client.req('POST', `${base()}/flags`, { key: 'vip', active: true, rolloutPercent: 100, filters: [{ conditions: [{ property: '$cohort', operator: 'in', value: [randomUUID()] }] }] });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.serverOnly, true, 'cohort rule is server_only');

  const defs = () => sdk().req('GET', `/i/v1/flags/definitions?key=${p.publicKey}&env=prod`);
  const f = (await A.client.req('POST', `${base()}/flags`, { key: 'checkout', active: false, rolloutPercent: 100 })).json;
  assert.equal((await defs()).json.flags.find((x: { key: string }) => x.key === 'checkout').active, false); // fills the cache
  assert.equal((await M.client.req('POST', `${base()}/flags/${f.id}/toggle`, {})).status, 403);
  const on = await A.client.req('POST', `${base()}/flags/${f.id}/toggle`, {});
  assert.equal(on.json.active, true);
  assert.equal((await defs()).json.flags.find((x: { key: string }) => x.key === 'checkout').active, true, 'definitions refreshed at once');
  assert.ok(!(await defs()).json.flags.some((x: { key: string }) => x.key === 'vip'), 'server_only flag never served to SDKs');

  await A.client.req('PATCH', `${base()}/flags/${f.id}`, { rolloutPercent: 10 });
  const hist = (await A.client.req('GET', `${base()}/flags/${f.id}/history`)).json;
  assert.deepEqual(hist.map((x: { version: number }) => x.version), [3, 2, 1]);
  assert.equal(hist[0].before.rolloutPercent, 100);
  assert.equal(hist[0].after.rolloutPercent, 10);

  const rb = await A.client.req('POST', `${base()}/flags/${f.id}/rollback`, { version: 1 });
  assert.equal(rb.status, 200, rb.text);
  assert.equal(rb.json.active, false);
  assert.equal(rb.json.version, 4);
  assert.equal((await defs()).json.flags.find((x: { key: string }) => x.key === 'checkout').active, false);
  const audit = (await h.owner.query(`SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE 'flag.%'`, [A.orgId])).rows.map((r) => r.action);
  assert.ok(audit.includes('flag.rollback') && audit.includes('flag.toggle'));
});

test('flags: dependent and scheduled flags', async () => {
  const parent = (await A.client.req('POST', `${base()}/flags`, { key: 'parent', active: false, rolloutPercent: 100 })).json;
  const child = await A.client.req('POST', `${base()}/flags`, { key: 'child', active: true, rolloutPercent: 100, dependsOn: 'parent' });
  assert.equal(child.json.effectiveActive, false);
  const get = async () => (await sdk().req('GET', `/i/v1/flags/definitions?key=${p.publicKey}&env=prod`)).json.flags.find((x: { key: string }) => x.key === 'child').active;
  assert.equal(await get(), false);
  await A.client.req('POST', `${base()}/flags/${parent.id}/toggle`, { active: true });
  assert.equal(await get(), true);
  assert.equal((await A.client.req('PATCH', `${base()}/flags/${parent.id}`, { dependsOn: 'child' })).status, 400, 'cycle refused');

  const sched = (await A.client.req('POST', `${base()}/flags`, { key: 'launch', scheduleOn: new Date(Date.now() + 3_600_000).toISOString() })).json;
  const { FlagsService } = await import('../flags/flags.service.js');
  const svc = h.app.get(FlagsService);
  await svc.applySchedule(A.orgId, sched.id, new Date());
  assert.equal((await A.client.req('GET', `${base()}/flags/${sched.id}`)).json.active, false, 'not due yet');
  await svc.applySchedule(A.orgId, sched.id, new Date(Date.now() + 7_200_000));
  const after = (await A.client.req('GET', `${base()}/flags/${sched.id}`)).json;
  assert.equal(after.active, true);
  assert.equal(after.scheduleOn, null);
});

test('consent: a new project starts with the default banner published; draft, publish, served by /i/v1/config, journal and CSV', async () => {
  const c = await A.client.req('GET', `${base()}/consent`);
  assert.equal(c.json.published.version, 1, 'published at project creation');
  assert.ok(c.json.published.publishedAt);
  assert.equal(c.json.draft, null);
  assert.ok(c.json.working.texts.fr.reject_all && c.json.working.texts.en.reject_all);
  const first = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json.consent;
  assert.equal(first.version, 1, 'served before anyone touched the consent page');
  assert.equal(first.validity_days, 180);
  assert.equal(first.regions, 'always', 'shown to every visitor: without a banner there is no consent, so no replay');
  assert.equal((await M.client.req('GET', `${base()}/consent`)).status, 403, 'administrators only');
  assert.equal((await A.client.req('PUT', `${base()}/consent`, { settings: { validity_days: 900 } })).status, 400);
  const draft = await A.client.req('PUT', `${base()}/consent`, { settings: { validity_days: 90, respect_gpc: true } });
  assert.equal(draft.status, 200, draft.text);
  assert.equal(draft.json.version, 2);
  assert.equal((await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json.consent.version, 1, 'a draft is not served: version 1 stays live');
  const pub = await A.client.req('POST', `${base()}/consent/publish`);
  assert.equal(pub.json.version, 2);
  const cfg = (await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json.consent;
  assert.equal(cfg.version, 2);
  assert.equal(cfg.validity_days, 90);
  assert.equal((await A.client.req('POST', `${base()}/consent/publish`)).status, 409, 'nothing left to publish');
  await A.client.req('PUT', `${base()}/consent`, { settings: { validity_days: 60 } });
  assert.equal((await A.client.req('POST', `${base()}/consent/publish`)).json.version, 3);
  assert.equal((await sdk().req('GET', `/i/v1/config?key=${p.publicKey}`)).json.consent.version, 3);

  const id = `c_${randomUUID()}`;
  await sdk().req('POST', '/i/v1/consent', { api_key: p.publicKey, consent_id: id, policy_version: 3, choices: { analytics: true, replay: false }, source: 'banner' });
  const logs = await A.client.req('GET', `${base()}/consent/logs?consentId=${id}`);
  assert.equal(logs.json.items.length, 1);
  const csv = await A.client.req('GET', `${base()}/consent/logs/export?source=banner`);
  assert.match(csv.headers.get('content-type')!, /text\/csv/);
  assert.ok(csv.text.split('\r\n')[0].startsWith('id,ts,consent_id'));
  assert.ok(csv.text.includes(id));
});

test('consent: every new project gets its own published default, in its own organization, and a failed creation leaves none behind', async () => {
  const org = await signup(h.base, 'consent-default');
  const created = await Promise.all([1, 2, 3].map((n) => org.client.req('POST', '/api/v1/projects', { name: `default-${n}` })));
  for (const r of created) {
    assert.equal(r.status, 201, r.text);
    const rows = (await h.owner.query('SELECT version, organization_id, published_at, settings FROM consent_configs WHERE project_id = $1', [r.json.id])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, 1);
    assert.equal(rows[0].organization_id, org.orgId);
    assert.ok(rows[0].published_at);
    assert.equal(rows[0].settings.enabled, true);
  }
  // Rejected before the insert (bad time zone): no project, so no orphan consent row either.
  const before = Number((await h.owner.query('SELECT count(*)::int AS n FROM consent_configs WHERE organization_id = $1', [org.orgId])).rows[0].n);
  assert.equal((await org.client.req('POST', '/api/v1/projects', { name: 'bad-tz', timezone: 'Mars/Phobos' })).status, 400);
  assert.equal(Number((await h.owner.query('SELECT count(*)::int AS n FROM consent_configs WHERE organization_id = $1', [org.orgId])).rows[0].n), before);
});

test('issues grouped; source map applied on a real stack through the CLI; reopened only by a newer version', async () => {
  const gen = new SourceMapGenerator({ file: 'app.js' });
  gen.addMapping({ generated: { line: 1, column: 10 }, original: { line: 42, column: 4 }, source: 'src/cart.ts', name: 'addToCart' });
  const dir = await mkdtemp(join(tmpdir(), 'st-maps-'));
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'assets', 'app.js.map'), gen.toString());
  const key = (await A.client.req('POST', `${base()}/api-keys`, { name: 'ci', scopes: ['sourcemaps'] })).json.secret;
  const cli = fileURLToPath(new URL('../../../../packages/cli/bin/sheeptrack.mjs', import.meta.url));
  const out = await promisify(execFile)(process.execPath, [cli, 'sourcemaps', 'upload', '--release', '1.0.0', '--dir', dir, '--url', h.base, '--key', key]);
  assert.match(out.stdout, /1\/1 files uploaded/);
  const noScope = (await A.client.req('POST', `${base()}/api-keys`, { name: 'ro', scopes: ['read'] })).json.secret;
  assert.equal((await new Client(h.base, { authorization: `Bearer ${noScope}` }).req('POST', '/api/v1/sourcemaps', new Uint8Array())).status, 403);

  const sid = `ses_${randomUUID()}`;
  const stack = 'TypeError: x is undefined\n    at fn (https://shop.example.com/assets/app.js?v=1:1:11)\n    at other (https://shop.example.com/lib.js:5:5)';
  const err = (release: string) => ev('$error', sid, { type: 'TypeError', message: 'x is undefined', stack, fingerprint: 'fp-cart', release });
  await post([err('1.0.0'), err('1.0.0')]);
  const list = (await A.client.req('GET', `${base()}/issues?version=1.0.0`)).json;
  assert.equal(list.items.length, 1, 'occurrences grouped');
  assert.equal(Number(list.items[0].count), 2);
  const issue = list.items[0];
  const d = (await A.client.req('GET', `${base()}/issues/${issue.id}`)).json;
  assert.equal(d.occurrences.length, 2);
  assert.match(d.occurrences[0].stackResolved, /addToCart \(src\/cart\.ts:42:5\)/);
  assert.ok(d.occurrences[0].stackResolved.includes('lib.js:5:5'), 'unmapped frames kept');
  assert.equal(d.sessions[0].id, sid);

  assert.equal((await A.client.req('PATCH', `${base()}/issues/${issue.id}`, { status: 'resolved' })).json.resolvedVersion, '1.0.0');
  await post([err('1.0.0')]);
  assert.equal((await A.client.req('GET', `${base()}/issues/${issue.id}`)).json.issue.status, 'resolved', 'same version: stays resolved');
  await post([err('1.1.0')]);
  const re = (await A.client.req('GET', `${base()}/issues/${issue.id}`)).json.issue;
  assert.equal(re.status, 'regressed');
  assert.deepEqual(re.versions.sort(), ['1.0.0', '1.1.0']);
  assert.equal((await A.client.req('GET', `${base()}/issues?status=resolved`)).json.items.length, 0);
});

let replaySid: string;
test('sessions: filters, sort, cursor pagination, chunk relay, deletion', async () => {
  replaySid = `ses_${randomUUID()}`;
  const s2 = `ses_${randomUUID()}`, s3 = `ses_${randomUUID()}`;
  await post([
    ev('$pageview', replaySid, { url: '/checkout', browser: 'Firefox', platform: 'web' }),
    ev('$feature_flag_called', replaySid, { flag: 'checkout', enabled: true, variant: 'blue' }),
    ev('$autocapture', replaySid, { selector: '#buy' }),
    ev('$rageclick', replaySid, { selector: '#buy', count: 3 }),
    ev('$errorclick', replaySid, { selector: '#buy', fingerprint: 'abc', type: 'TypeError' }),
    ev('$click_custom', replaySid, {}),
    ev('$pageview', s2, { url: '/home', browser: 'Chrome', platform: 'web' }),
    ev('$pageview', s3, { url: '/about', browser: 'Safari', platform: 'web' }), // keeps the pagination below independent of other tests' sessions
  ]);
  const ids = async (q: string) => (await A.client.req('GET', `${base()}/sessions?${q}`)).json.items.map((s: { id: string }) => s.id);
  assert.deepEqual(await ids('rageClick=true'), [replaySid]);
  assert.deepEqual(await ids('errorClick=true'), [replaySid]);
  const noErrorClick = await ids('errorClick=false');
  assert.ok(noErrorClick.includes(s2) && noErrorClick.includes(s3) && !noErrorClick.includes(replaySid));
  assert.deepEqual(await ids('flag=checkout%3Dblue'), [replaySid]);
  assert.deepEqual(await ids('flag=checkout%3Dred'), []);
  assert.deepEqual(await ids('clickedSelector=%23buy'), [replaySid]);
  assert.deepEqual(await ids('url=check'), [replaySid]);
  assert.deepEqual(await ids('browser=chrome'), [s2]);
  assert.deepEqual(await ids('event=%24click_custom'), [replaySid]);
  assert.deepEqual(await ids('distinctId=nobody'), []);
  assert.equal((await A.client.req('GET', `${base()}/sessions?cursor=garbage`)).status, 400);

  const page1 = (await A.client.req('GET', `${base()}/sessions?limit=2&sort=startedAt&order=desc&environment=prod`)).json;
  assert.equal(page1.items.length, 2);
  assert.ok(page1.nextCursor);
  const page2 = (await A.client.req('GET', `${base()}/sessions?limit=2&cursor=${page1.nextCursor}`)).json;
  assert.ok(page2.items.every((s: { id: string }) => !page1.items.some((x: { id: string }) => x.id === s.id)), 'no overlap between pages');

});

test('sessions: replay chunks relayed (gzip), share links (expiry, revocation, scope), deletion', async () => {
  // Published consent from the consent test would block raw chunks: drop it for this project, then ingest one chunk.
  await h.owner.query('DELETE FROM consent_configs WHERE project_id = $1', [p.id]);
  const { IngestService } = await import('../ingest/ingest.service.js');
  h.app.get(IngestService).invalidate(p.id);
  const sid = `ses_${randomUUID()}`;
  const payload = { distinct_id: 'u1', consent: { categories: { replay: true } }, first_ts: Date.now() - 2000, last_ts: Date.now(), events: [{ type: 4, marker: 'hello' }] };
  assert.equal((await sdk().req('POST', `/i/v1/replay/${sid}/chunks?key=${p.publicKey}&seq=0`, gzipSync(Buffer.from(JSON.stringify(payload))), { 'content-type': 'text/plain' })).status, 202);

  const chunks = await A.client.req('GET', `${base()}/sessions/${sid}/replay`);
  assert.deepEqual(chunks.json.map((c: { seq: number; kind: string }) => [c.seq, c.kind]), [[0, 'dom']]);
  const raw = await fetch(`${h.base}${base()}/sessions/${sid}/replay/0`, { headers: { cookie: `st_session=${A.client.cookies.get('st_session')}` }});
  assert.equal(raw.headers.get('content-encoding'), 'gzip');
  assert.equal(((await raw.json()) as any).events[0].marker, 'hello');
  // A client that refuses gzip gets plain JSON, and caches are told the body depends on Accept-Encoding.
  const plain = await fetch(`${h.base}${base()}/sessions/${sid}/replay/0`, { headers: { cookie: `st_session=${A.client.cookies.get('st_session')}`, 'accept-encoding': 'identity' }});
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.match(plain.headers.get('vary') ?? '', /Accept-Encoding/i);
  assert.equal(((await plain.json()) as any).events[0].marker, 'hello');
  assert.equal((await A.client.req('GET', `${base()}/sessions/${sid}/replay/abc`)).status, 400);

  const link = await A.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1 });
  assert.equal(link.status, 201, link.text);
  const share = (path = '') => sdk().req('GET', `/api/v1/share/${link.json.token}${path}`);
  assert.equal((await share()).json.session.id, sid);
  assert.equal((await share(`/sessions/${sid}/replay`)).json.length, 1);
  assert.equal((await share(`/sessions/${sid}/replay/0`)).status, 200);
  assert.equal((await share(`/sessions/${replaySid}`)).status, 404, 'only the shared session');
  assert.equal((await share('/sessions')).status, 404, 'replay link has no session list');
  assert.equal((await sdk().req('GET', '/api/v1/share/not-a-real-token-at-all-0000')).status, 404);
  assert.ok(!JSON.stringify((await A.client.req('GET', `${base()}/share-links`)).json).includes(link.json.token), 'token stored hashed, never listed');

  assert.equal((await M.client.req('POST', `${base()}/share-links`, { targetKind: 'project' })).status, 403, 'whole-project links need an admin');
  // Revocation: a member revokes their own links only; the list says which are theirs.
  const ml = await M.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1 });
  assert.equal(ml.status, 201, ml.text);
  assert.equal((await M.client.req('DELETE', `${base()}/share-links/${link.json.id}`)).status, 403, 'not their link');
  assert.equal((await sdk().req('GET', `/api/v1/share/${link.json.token}`)).status, 200, 'still live after the refused revoke');
  const listed = (await M.client.req('GET', `${base()}/share-links`)).json as { id: string; mine: boolean }[];
  assert.deepEqual([link.json.id, ml.json.id].map((id) => listed.find((l) => l.id === id)?.mine), [false, true]);
  assert.equal((await M.client.req('DELETE', `${base()}/share-links/${ml.json.id}`)).status, 204);
  assert.equal((await M.client.req('DELETE', `${base()}/share-links/${ml.json.id}`)).status, 404, 'already revoked');
  assert.equal((await sdk().req('GET', `/api/v1/share/${ml.json.token}`)).status, 404);
  // A removed member's links die with the membership.
  const X = await signup(h.base, 'prod-x');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [X.userId, A.orgId]);
  const xl = await X.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1 });
  assert.equal(xl.status, 201, xl.text);
  const keyOf = (name: string, by: string) => h.owner.query(
    `INSERT INTO api_keys (project_id, organization_id, name, key_hash, prefix, scopes, created_by) VALUES ($1, $2, $3, $4, 'sk_test', ARRAY['read'], $5)`,
    [p.id, A.orgId, name, `hash-${randomUUID()}`, by]);
  await keyOf('by-x', X.userId);
  await keyOf('by-owner', A.userId);
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/members/${X.userId}`)).status, 204);
  assert.equal((await sdk().req('GET', `/api/v1/share/${xl.json.token}`)).status, 404, 'revoked with the member');
  const revoked = await h.owner.query(`SELECT name, revoked_at IS NOT NULL AS revoked FROM api_keys WHERE project_id = $1 AND name IN ('by-x', 'by-owner') ORDER BY name`, [p.id]);
  assert.deepEqual(revoked.rows.map((r: { name: string; revoked: boolean }) => [r.name, r.revoked]), [['by-owner', false], ['by-x', true]], 'API keys die with their creator, the others stay');

  const proj = (await A.client.req('POST', `${base()}/share-links`, { targetKind: 'project' })).json;
  const pl = await sdk().req('GET', `/api/v1/share/${proj.token}/sessions?limit=1`);
  assert.equal(pl.status, 200);
  assert.equal(pl.json.items.length, 1);

  await h.owner.query(`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE id = $1`, [link.json.id]);
  assert.equal((await share()).status, 404, 'expired');
  assert.equal((await A.client.req('DELETE', `${base()}/share-links/${proj.id}`)).status, 204);
  assert.equal((await sdk().req('GET', `/api/v1/share/${proj.token}/sessions`)).status, 404, 'revoked');

  assert.equal((await M.client.req('DELETE', `${base()}/sessions/${sid}`)).status, 403);
  assert.equal((await A.client.req('DELETE', `${base()}/sessions/${sid}`)).status, 204);
  assert.equal((await A.client.req('GET', `${base()}/sessions/${sid}`)).status, 404);
  assert.equal((await h.owner.query('SELECT count(*)::int n FROM replay_chunks WHERE session_id = $1', [sid])).rows[0].n, 0);
});
