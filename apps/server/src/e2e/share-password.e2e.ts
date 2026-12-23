// Password on share links (#203) against the real stack: nothing of a protected link leaves before the password, the unlock grant,
// the per-link attempt limit (also under parallel guesses), revoked and expired links, old links without a password, roles and tenancy.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

process.env.TRUST_PROXY = 'loopback'; // read when the app is imported: X-Forwarded-For stands for the client address

let h: Harness;
let UNLOCK_TRIES: number;
let A: Awaited<ReturnType<typeof signup>>;
let V: Awaited<ReturnType<typeof signup>>; // viewer of A
let B: Awaited<ReturnType<typeof signup>>; // other organization
let project: { id: string; publicKey: string };
const sid = `ses_pw_${randomUUID()}`;
const PASSWORD = 'correct horse battery';
const base = () => `/api/v1/projects/${project.id}`;
let ipSeq = 0;
/** A client from its own address: each one has a fresh per-IP budget, so only the per-link limit is under test. */
const anon = (ip = `198.51.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`) => new Client(h.base, { 'x-forwarded-for': ip });

async function share(body: object = {}): Promise<{ id: string; token: string; hasPassword: boolean }> {
  const r = await A.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, expiresInDays: 1, ...body });
  assert.equal(r.status, 201, r.text);
  return r.json;
}
const unlock = (token: string, password: string, c = anon()) => c.req('POST', `/api/v1/share/${token}/unlock`, { password });
const routes = (token: string) => [`/api/v1/share/${token}`, `/api/v1/share/${token}/sessions/${sid}`, `/api/v1/share/${token}/sessions/${sid}/replay`, `/api/v1/share/${token}/sessions/${sid}/replay/0`];

before(async () => {
  h = await start();
  ({ UNLOCK_TRIES } = await import('../share-links/share-links.service.js')); // not at the top: it reads the config
  A = await signup(h.base, 'spw');
  V = await signup(h.base, 'spw-viewer');
  B = await signup(h.base, 'spw-other');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  project = (await A.client.req('POST', '/api/v1/projects', { name: 'spw', allowedOrigins: ['https://shop.example.com'] })).json;
  const batch = ['$pageview', '$error'].map((event, i) => ({ id: uuid7(), event, ts: new Date(Date.now() - 5000 + i * 100).toISOString(), distinct_id: 'u1', session_id: sid, props: { url: 'https://shop.example.com/cart', message: 'boom' } }));
  const r = await new Client(h.base, { origin: 'https://shop.example.com' }).req('POST', '/i/v1/events', { api_key: project.publicKey, sent_at: new Date().toISOString(), batch });
  assert.equal(r.status, 202, r.text);
});
after(() => h?.close());

test('a link without a password opens as before, and the list says which links ask for one', async () => {
  const open = await share();
  const locked = await share({ password: PASSWORD });
  assert.equal(open.hasPassword, false);
  assert.equal(locked.hasPassword, true);
  const info = await anon().req('GET', `/api/v1/share/${open.token}`);
  assert.equal(info.status, 200, info.text);
  assert.equal(info.json.session.id, sid);
  assert.equal(info.json.hasPassword, false);
  const list = (await A.client.req('GET', `${base()}/share-links`)).json as { id: string; hasPassword: boolean; passwordHash?: unknown }[];
  assert.equal(list.find((l) => l.id === open.id)?.hasPassword, false);
  assert.equal(list.find((l) => l.id === locked.id)?.hasPassword, true);
  assert.ok(list.every((l) => !('passwordHash' in l)), 'the hash never leaves the server');
  // Stored as argon2id, like account passwords; the audit entry says a password was set, never which one.
  const row = (await h.owner.query('SELECT password_hash FROM share_links WHERE id = $1', [locked.id])).rows[0];
  assert.match(row.password_hash, /^\$argon2id\$/);
  const audit = (await h.owner.query(`SELECT metadata::text AS meta FROM audit_log WHERE target = $1 AND action = 'share_link.create'`, [locked.id])).rows[0];
  assert.ok(audit.meta.includes('"hasPassword": true') || audit.meta.includes('"hasPassword":true'), audit.meta);
  assert.ok(!audit.meta.includes(PASSWORD));
});

test('a protected link shows nothing before the password: every route answers the same bare 401', async () => {
  const l = await share({ password: PASSWORD });
  for (const path of routes(l.token)) {
    for (const grant of [undefined, '', 'g1.99999999999999.AAAA', 'garbage', `g1.${Date.now() + 60_000}.${'A'.repeat(43)}`]) {
      const r = await anon().req('GET', path, undefined, grant === undefined ? {} : { 'x-share-unlock': grant });
      assert.equal(r.status, 401, `${path} ${grant}: ${r.text}`);
      assert.deepEqual(Object.keys(r.json).sort(), ['error', 'message', 'statusCode']);
      assert.equal(r.json.error, 'password_required');
      for (const leak of [project.id, sid, 'expiresAt', 'replay', 'boom']) assert.ok(!r.text.includes(leak), `${path} leaks ${leak}`);
    }
  }
  // The password in a query string opens nothing: only the body of the unlock request counts.
  assert.equal((await anon().req('GET', `/api/v1/share/${l.token}?password=${encodeURIComponent(PASSWORD)}`)).status, 401);
});

test('unlock: a wrong password is one plain answer, the right one gives a grant that opens this link only, in a header', async () => {
  const l = await share({ password: PASSWORD });
  const other = await share({ password: PASSWORD });
  for (const wrong of ['x', PASSWORD.toUpperCase(), `${PASSWORD} `, 'é'.repeat(128), '\r\nX-Injected: 1']) {
    const r = await unlock(l.token, wrong);
    assert.equal(r.status, 401, r.text);
    assert.deepEqual(r.json, { statusCode: 401, error: 'wrong_password', message: 'Wrong password' });
  }
  assert.equal((await unlock(l.token, 'x'.repeat(129))).status, 400, 'over the length cap: refused before any hashing');
  assert.equal((await anon().req('POST', `/api/v1/share/${l.token}/unlock`, {})).status, 400);
  const ok = await unlock(l.token, PASSWORD);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const grant = ok.json.grant as string;
  assert.ok(!grant.includes(PASSWORD));
  assert.ok(Date.parse(ok.json.expiresAt) <= Date.now() + 12 * 3_600_000 + 5000);
  const c = anon();
  for (const path of routes(l.token).slice(0, 3)) assert.equal((await c.req('GET', path, undefined, { 'x-share-unlock': grant })).status, 200, path);
  const info = await c.req('GET', `/api/v1/share/${l.token}`, undefined, { 'x-share-unlock': grant });
  assert.equal(info.json.session.id, sid);
  assert.equal(info.json.hasPassword, true);
  // The same password on another link is another link: its grant does not carry over.
  assert.equal((await c.req('GET', `/api/v1/share/${other.token}`, undefined, { 'x-share-unlock': grant })).status, 401);
  // A grant with its expiry pushed further is refused (the signature covers it).
  const [v, , mac] = grant.split('.');
  assert.equal((await c.req('GET', `/api/v1/share/${l.token}`, undefined, { 'x-share-unlock': `${v}.${Date.now() + 86_400_000}.${mac}` })).status, 401);
  // Unlocking a link that has no password is a mistake, not a way in.
  assert.equal((await unlock((await share()).token, 'whatever')).status, 400);
});

test('brute force: past the tries of the window every try is refused, the right password too, whatever the address; the window then reopens', async () => {
  const l = await share({ password: PASSWORD });
  for (let i = 0; i < UNLOCK_TRIES; i++) assert.equal((await unlock(l.token, `guess-${i}`)).status, 401);
  const blocked = await unlock(l.token, PASSWORD);
  assert.equal(blocked.status, 429, blocked.text);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await unlock(l.token, PASSWORD, anon('203.0.113.77'))).status, 429, 'another address shares the per-link limit');
  await h.owner.query(`UPDATE share_links SET unlock_window_at = now() - interval '16 minutes' WHERE id = $1`, [l.id]);
  assert.equal((await unlock(l.token, PASSWORD)).status, 200);
});

test('parallel guesses cannot get past the limit: at most the allowed number of tries are checked', async () => {
  const l = await share({ password: PASSWORD });
  const results = await Promise.all(Array.from({ length: UNLOCK_TRIES * 3 }, (_, i) => unlock(l.token, `guess-${i}`)));
  const checked = results.filter((r) => r.status === 401).length;
  assert.equal(checked, UNLOCK_TRIES, results.map((r) => r.status).join(','));
  assert.equal(results.filter((r) => r.status === 429).length, UNLOCK_TRIES * 2);
});

test('a failed try spends the per-IP failure budget too: one address cannot spray many links', async () => {
  const ip = '203.0.113.200';
  const links = await Promise.all(Array.from({ length: 4 }, () => share({ password: PASSWORD })));
  let limited = false;
  for (let i = 0; i < 12 && !limited; i++) limited = (await unlock(links[i % links.length].token, `guess-${i}`, anon(ip))).status === 429;
  assert.ok(limited, 'the same address is slowed down across links');
});

test('revoked and expired links: the unlock and an earlier grant both stop at once', async () => {
  const l = await share({ password: PASSWORD });
  const grant = (await unlock(l.token, PASSWORD)).json.grant as string;
  assert.equal((await anon().req('GET', `/api/v1/share/${l.token}`, undefined, { 'x-share-unlock': grant })).status, 200);
  assert.equal((await A.client.req('DELETE', `${base()}/share-links/${l.id}`)).status, 204);
  assert.equal((await anon().req('GET', `/api/v1/share/${l.token}`, undefined, { 'x-share-unlock': grant })).status, 404);
  assert.equal((await unlock(l.token, PASSWORD)).status, 404);
  const e = await share({ password: PASSWORD });
  const g2 = (await unlock(e.token, PASSWORD)).json.grant as string;
  await h.owner.query(`UPDATE share_links SET expires_at = now() - interval '1 second' WHERE id = $1`, [e.id]);
  assert.equal((await anon().req('GET', `/api/v1/share/${e.token}`, undefined, { 'x-share-unlock': g2 })).status, 404);
  assert.equal((await unlock(e.token, PASSWORD)).status, 404);
});

test('a project link with a password: the session list needs the grant too', async () => {
  const r = await A.client.req('POST', `${base()}/share-links`, { targetKind: 'project', expiresInDays: 1, password: PASSWORD });
  assert.equal(r.status, 201, r.text);
  assert.equal((await anon().req('GET', `/api/v1/share/${r.json.token}/sessions`)).status, 401);
  const grant = (await unlock(r.json.token, PASSWORD)).json.grant as string;
  const list = await anon().req('GET', `/api/v1/share/${r.json.token}/sessions`, undefined, { 'x-share-unlock': grant });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.items.some((s: { id: string }) => s.id === sid));
});

test('creating: password bounds just inside and outside, a viewer and another organization cannot', async () => {
  for (const [password, status] of [['1234567', 400], ['12345678', 201], ['p'.repeat(128), 201], ['p'.repeat(129), 400], [12345678, 400]] as const) {
    const r = await A.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, password });
    assert.equal(r.status, status, `${String(password).length}: ${r.text}`);
  }
  assert.equal((await V.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, password: PASSWORD })).status, 403);
  const foreign = await B.client.req('POST', `${base()}/share-links`, { targetKind: 'replay', targetId: sid, password: PASSWORD });
  assert.ok([403, 404].includes(foreign.status), foreign.text);
});
