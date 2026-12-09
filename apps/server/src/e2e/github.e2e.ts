// Per-project GitHub integration against the real stack and a fake GitHub (fake-github.ts): matrix R1–R10, R12 of plan-github-integration.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startFakeGithub, type FakeGithub, type FakeRepo } from './fake-github.js';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let gh: FakeGithub;
let shop: FakeRepo;
let other: FakeRepo;
let A: Awaited<ReturnType<typeof signup>>;
let svc: { reconcile(now?: Date): Promise<void> };
let sign: (raw: string | Buffer, secret: string) => string;
const projects: string[] = [];

const DAY = 86_400_000;
const published = (id: number, tag: string, daysAgo: number) => ({ id, tag_name: tag, draft: false, published_at: new Date(Date.now() - daysAgo * DAY).toISOString() });

before(async () => {
  gh = await startFakeGithub();
  process.env.GITHUB_API_URL = gh.url; // read once by config.ts, at the app's first import (start() below)
  shop = gh.addRepo('acme/shop', { private: false, releases: [published(11, 'v1.0.0', 3), published(12, 'v1.1.0', 1), { id: 13, tag_name: 'v2.0.0-draft', draft: true, published_at: null }] });
  other = gh.addRepo('acme/other');
  h = await start();
  // The 30 s job would race the explicit reconcile() calls below.
  const { SchedulerRegistry } = await import('@nestjs/schedule');
  h.app.get(SchedulerRegistry).deleteInterval('github-sync');
  const { GithubService } = await import('../github/github.service.js');
  svc = h.app.get(GithubService);
  ({ signGithubPayload: sign } = await import('../github/github.lib.js'));
  A = await signup(h.base, 'github');
});

after(async () => {
  // Leftover links would be polled against the real api.github.com by every later boot on this database.
  for (const id of projects) await A?.client.req('DELETE', `/api/v1/projects/${id}`);
  await h?.close();
  await gh?.close();
});

async function newProject(name: string) {
  const p = (await A.client.req('POST', '/api/v1/projects', { name })).json as { id: string; publicKey: string };
  projects.push(p.id);
  return p;
}
const ingest = (p: { publicKey: string }, message: string, release = '1.0.0', n = 1) => new Client(h.base).req('POST', '/i/v1/events', {
  api_key: p.publicKey, sent_at: '',
  batch: Array.from({ length: n }, () => ({ id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'u1', session_id: `ses_${randomUUID()}`,
    // Explicit fingerprint: the server's own one folds digits, so "burst 01" and "burst 02" would be one issue.
    props: { type: 'TypeError', message, fingerprint: `fp-${message}`, stack: `TypeError: ${message}\n    at f (https://shop.example.com/assets/app.js:1:2)`, release } })),
});
const issues = async (pid: string) => (await A.client.req('GET', `/api/v1/projects/${pid}/issues?status=open,regressed,resolved,ignored&limit=200`)).json.items as any[];
const issueOf = async (pid: string, message: string) => (await issues(pid)).find((i) => i.title.includes(message));
const connect = (pid: string, body: object) => A.client.req('PUT', `/api/v1/projects/${pid}/github`, body);
const settings = async (pid: string) => (await A.client.req('GET', `/api/v1/projects/${pid}/github`)).json;
const link = async (pid: string) => (await h.owner.query('SELECT * FROM github_links WHERE project_id = $1', [pid])).rows[0];
const deliver = (pid: string, event: string, payload: object, secret: string, form = false) => {
  const raw = form ? `payload=${encodeURIComponent(JSON.stringify(payload))}` : JSON.stringify(payload);
  return new Client(h.base).req('POST', `/api/v1/github/webhook/${pid}`, new TextEncoder().encode(raw), {
    'x-github-event': event, 'x-hub-signature-256': sign(raw, secret), 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
  });
};
/** A signed-in member of A's organization with `role` (invitation accepted the way the e-mailed link would). */
async function member(role: 'viewer' | 'member'): Promise<Client> {
  const inv = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `gh-${role}-${randomUUID()}@e2e.test`, role });
  assert.equal(inv.status, 201, inv.text);
  const { randomToken, sha256 } = await import('../core/crypto.js');
  const token = randomToken();
  await h.owner.query('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);
  const c = new Client(h.base);
  const acc = await c.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' });
  assert.equal(acc.status, 200, acc.text);
  return c;
}
const repoRef = (r: FakeRepo) => ({ id: r.id, full_name: r.full_name, html_url: r.html_url });
const fakeIssue = (r: FakeRepo, n: number) => r.issues.find((i) => i.number === n)!;
const created = (r: FakeRepo) => r.issues.length;

test('R1 connect: bad token / unknown repo are readable 400s with nothing saved; a good one saves the link, the label and the releases', async () => {
  const p = await newProject('gh-connect');
  let r = await connect(p.id, { repo: 'acme/shop', token: 'bad-token-xx' });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /refused the token/);
  r = await connect(p.id, { repo: 'acme/missing', token: 'good-token' });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /not found/i);
  assert.equal((await connect(p.id, { repo: 'acme/shop' })).status, 400, 'first connection needs a token');
  assert.equal((await connect(p.id, { repo: 'acme/../x', token: 'good-token' })).status, 400, 'repo shape checked before any call');
  assert.equal((await h.owner.query('SELECT github_repo FROM projects WHERE id = $1', [p.id])).rows[0].github_repo, null);
  assert.equal(await link(p.id), undefined, 'nothing saved');

  r = await connect(p.id, { repo: 'ACME/Shop', token: 'good-token', tagPrefix: 'v', sourceRoot: '/web' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.repo, 'acme/shop', 'canonical name from GitHub');
  assert.equal(r.json.htmlUrl, 'https://github.example.test/acme/shop');
  assert.equal(r.json.private, false);
  assert.equal(r.json.tokenHint, 'oken');
  assert.equal(r.json.sourceRoot, 'web/');
  assert.match(r.json.webhookUrl, new RegExp(`^https?://[^/]+/api/v1/github/webhook/${p.id}$`));
  assert.ok(r.json.webhookSecret?.length >= 32);
  assert.ok(shop.labels.has('sheeptrack'));
  const notes = (await A.client.req('GET', `/api/v1/projects/${p.id}/annotations`)).json.map((a: any) => a.text).sort();
  assert.deepEqual(notes, ['Release v1.0.0', 'Release v1.1.0'], 'published releases only');
  // Same repo, new token: re-checked, releases not duplicated, the label "already exists" (422) is fine.
  assert.equal((await connect(p.id, { repo: 'acme/shop', token: 'good-token' })).status, 200);
  assert.equal((await A.client.req('GET', `/api/v1/projects/${p.id}/annotations`)).json.length, 2);
  const audit = (await h.owner.query(`SELECT action, metadata FROM audit_log WHERE target = $1 AND action LIKE 'github.%' ORDER BY ts`, [p.id])).rows;
  assert.deepEqual(audit.map((x) => x.action), ['github.connect', 'github.update']);
  assert.ok(!JSON.stringify(audit).includes('good-token'), 'the token is never audited');
});

test('a viewer sees the repo in the projects list, never the token or the secret; PATCH cannot write the github columns', async () => {
  const p = await newProject('gh-viewer');
  const s = (await connect(p.id, { repo: 'acme/shop', token: 'good-token' })).json;
  const viewer = await member('viewer');
  const list = await viewer.req('GET', '/api/v1/projects');
  assert.equal(list.status, 200);
  const row = list.json.find((x: any) => x.id === p.id);
  assert.equal(row.role, 'viewer');
  assert.equal(row.githubRepo, 'acme/shop');
  assert.equal(row.githubHtmlUrl, 'https://github.example.test/acme/shop');
  assert.ok(!list.text.includes('good-token') && !list.text.includes(s.webhookSecret), 'no token, no secret');
  assert.ok(!('tokenEnc' in row) && !('webhookSecretEnc' in row));
  assert.equal((await viewer.req('GET', `/api/v1/projects/${p.id}/github`)).status, 403, 'only admins read the secret');
  const patch = await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { githubRepo: 'evil/repo' });
  assert.equal(patch.status, 400, 'only the GitHub routes write the github columns');
  const patch2 = await A.client.req('PATCH', `/api/v1/projects/${p.id}`, { githubAutoIssues: true });
  assert.equal(patch2.status, 400);
});

test('roles: a member cannot read or change the link (secret), an API key never reaches it', async () => {
  const p = await newProject('gh-roles');
  await connect(p.id, { repo: 'acme/shop', token: 'good-token' });
  const m = await member('member');
  assert.equal((await m.req('GET', `/api/v1/projects/${p.id}/github`)).status, 403);
  assert.equal((await m.req('PUT', `/api/v1/projects/${p.id}/github`, { repo: 'acme/other' })).status, 403);
  assert.equal((await m.req('DELETE', `/api/v1/projects/${p.id}/github`)).status, 403);
  const key = (await A.client.req('POST', `/api/v1/projects/${p.id}/api-keys`, { name: 'w', scopes: ['write'] })).json.secret;
  const k = new Client(h.base, { authorization: `Bearer ${key}` });
  assert.equal((await k.req('GET', `/api/v1/projects/${p.id}/github`)).status, 403);
  assert.equal((await k.req('PUT', `/api/v1/projects/${p.id}/github`, { repo: 'acme/other' })).status, 403);
  assert.equal((await k.req('DELETE', `/api/v1/projects/${p.id}/github`)).status, 403);
});

test('webhook: no change without a valid signature; unknown project, no link, bad signature → the same 401; ping and form bodies accepted', async () => {
  const p = await newProject('gh-hook');
  const { webhookSecret: secret } = (await connect(p.id, { repo: 'acme/shop', token: 'good-token' })).json;
  await ingest(p, 'hook boom');
  const i = await issueOf(p.id, 'hook boom');
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).status, 200);
  const n = (await issueOf(p.id, 'hook boom')).githubIssueNumber;
  const closed = { action: 'closed', issue: { number: n }, repository: repoRef(shop) };

  for (const [what, r] of [
    ['bad signature', await deliver(p.id, 'issues', closed, 'wrong-secret')],
    ['unknown project', await deliver(randomUUID(), 'issues', closed, secret)],
    ['not a uuid', await new Client(h.base).req('POST', '/api/v1/github/webhook/nope', new TextEncoder().encode('{}'), { 'x-hub-signature-256': sign('{}', secret) })],
    ['no signature', await new Client(h.base).req('POST', `/api/v1/github/webhook/${p.id}`, new TextEncoder().encode(JSON.stringify(closed)), { 'x-github-event': 'issues' })],
  ] as const) {
    assert.equal(r.status, 401, what);
    assert.ok(!/signature|project|link/i.test(r.text), `${what}: no detail (${r.text})`);
  }
  assert.equal((await issueOf(p.id, 'hook boom')).status, 'open', 'nothing changed');
  assert.equal((await link(p.id)).last_webhook_at, null, 'invalid deliveries are not recorded');

  const ping = await deliver(p.id, 'ping', { zen: 'Keep it logically awesome.', hook_id: 1 }, secret);
  assert.equal(ping.status, 204);
  assert.ok((await link(p.id)).last_webhook_at, 'ping recorded');
  // Another repo's event, signed with the right secret: ignored.
  assert.equal((await deliver(p.id, 'issues', { ...closed, repository: repoRef(other) }, secret)).status, 204);
  assert.equal((await issueOf(p.id, 'hook boom')).status, 'open');
  // Form-encoded body.
  assert.equal((await deliver(p.id, 'issues', closed, secret, true)).status, 204);
  assert.equal((await issueOf(p.id, 'hook boom')).status, 'resolved');
});

test('webhook: bad signatures are rate limited per IP; a throttled IP is refused before any work, then passes again', async () => {
  const p = await newProject('gh-hook-rate');
  const { webhookSecret: secret } = (await connect(p.id, { repo: 'acme/shop', token: 'good-token' })).json;
  const codes: number[] = [];
  for (let i = 0; i < 40; i++) codes.push((await deliver(p.id, 'ping', { i }, 'wrong')).status);
  assert.ok(codes.includes(429) && codes.every((c) => c === 401 || c === 429), codes.join());
  // While throttled, the IP is refused before any lookup or HMAC (valid or not); once the wait is over, valid deliveries pass.
  const blocked = await deliver(p.id, 'ping', { ok: 1 }, secret);
  assert.equal(blocked.status, 429);
  await new Promise((ok) => setTimeout(ok, Number(blocked.headers.get('retry-after') ?? 1) * 1000 + 50));
  assert.equal((await deliver(p.id, 'ping', { ok: 2 }, secret)).status, 204, 'a valid delivery passes after the wait');
});

test('R2 manual create: one GitHub issue, the existing one on retry; GitHub refusal (4xx) → 502 and the claim released', async () => {
  const p = await newProject('gh-manual');
  await connect(p.id, { repo: 'acme/other', token: 'good-token' });
  await ingest(p, 'manual jane@example.com failure', '1.4.0');
  const i = await issueOf(p.id, 'manual');
  const before = created(other);
  gh.force({ method: 'POST', path: /\/issues$/, status: 422 });
  let r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(r.status, 502);
  assert.match(r.json.message, /GitHub answered 422/);
  assert.equal((await issueOf(p.id, 'manual')).githubState, null, 'claim released');

  r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.githubState, 'open');
  assert.equal(created(other), before + 1);
  const gi = fakeIssue(other, r.json.githubIssueNumber);
  assert.equal(r.json.githubIssueUrl, gi.html_url);
  assert.ok(gi.labels.includes('sheeptrack'));
  assert.ok(gi.body.includes(`<!-- sheeptrack:issue:${i.id} -->`));
  assert.ok(!gi.title.includes('jane@example.com') && !gi.body.includes('jane@example.com'), 'redacted');
  assert.ok(!gi.body.includes('u1'), 'no distinct id');
  const again = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(again.json.githubIssueNumber, r.json.githubIssueNumber);
  assert.equal(created(other), before + 1, 'never two GitHub issues');
  // Concurrent clicks: one creation.
  await ingest(p, 'manual twin');
  const twin = await issueOf(p.id, 'manual twin');
  const both = await Promise.all([1, 2, 3].map(() => A.client.req('POST', `/api/v1/projects/${p.id}/issues/${twin.id}/github`)));
  assert.ok(both.every((x) => x.status === 200 || x.status === 409), both.map((x) => x.status).join());
  assert.equal(created(other), before + 2);
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${randomUUID()}/github`)).status, 404);
});

test('R6 webhook closed / reopened; own echoes change nothing; unknown numbers are 204', async () => {
  const p = await newProject('gh-r6');
  const { webhookSecret: secret } = (await connect(p.id, { repo: 'acme/shop', token: 'good-token' })).json;
  await ingest(p, 'r6 boom', '2.1.0');
  const i = await issueOf(p.id, 'r6 boom');
  const n = (await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).json.githubIssueNumber;
  const ev = (action: string, number = n) => deliver(p.id, 'issues', { action, issue: { number }, repository: repoRef(shop) }, secret);

  assert.equal((await ev('closed')).status, 204);
  let row = await issueOf(p.id, 'r6 boom');
  assert.deepEqual([row.status, row.resolvedVersion, row.githubState], ['resolved', '2.1.0', 'closed']);
  const audits = async () => (await h.owner.query(`SELECT actor, metadata FROM audit_log WHERE target = $1 AND action = 'issue.status' ORDER BY ts`, [i.id])).rows;
  assert.equal((await audits()).length, 1);
  assert.equal((await audits())[0].actor, 'github:webhook');
  assert.equal((await ev('closed')).status, 204, 'echo');
  assert.equal((await audits()).length, 1, 'an echo writes nothing');

  assert.equal((await ev('reopened')).status, 204);
  row = await issueOf(p.id, 'r6 boom');
  assert.deepEqual([row.status, row.resolvedVersion, row.githubState], ['open', null, 'open']);
  assert.equal((await audits()).length, 2);

  // Ignored in SheepTrack, closed on GitHub by the job: the echo must not turn "ignored" into "resolved".
  await A.client.req('PATCH', `/api/v1/projects/${p.id}/issues/${i.id}`, { status: 'ignored' });
  await svc.reconcile();
  assert.equal(fakeIssue(shop, n).state, 'closed');
  assert.equal(fakeIssue(shop, n).state_reason, 'not_planned');
  await ev('closed');
  assert.equal((await issueOf(p.id, 'r6 boom')).status, 'ignored');
  assert.equal((await ev('closed', 99_999)).status, 204, 'unknown issue number');
});

test('R5 / R4: resolving closes the GitHub issue with a comment; a regression reopens it naming the version', async () => {
  const p = await newProject('gh-r45');
  await connect(p.id, { repo: 'acme/shop', token: 'good-token' });
  await ingest(p, 'r45 boom', '1.2.0');
  const i = await issueOf(p.id, 'r45 boom');
  const n = (await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).json.githubIssueNumber;
  await A.client.req('PATCH', `/api/v1/projects/${p.id}/issues/${i.id}`, { status: 'resolved' });
  await svc.reconcile();
  assert.equal(fakeIssue(shop, n).state, 'closed');
  assert.equal(fakeIssue(shop, n).state_reason, 'completed');
  assert.match(shop.comments.filter((c) => c.issue === n).at(-1)!.body, /Resolved in SheepTrack \(fixed in version `1\.2\.0`\)/);
  assert.equal((await issueOf(p.id, 'r45 boom')).githubState, 'closed');
  const comments = shop.comments.length;
  await svc.reconcile();
  assert.equal(shop.comments.length, comments, 'in sync: nothing posted again');

  await ingest(p, 'r45 boom', '1.3.0');
  assert.equal((await issueOf(p.id, 'r45 boom')).status, 'regressed');
  await svc.reconcile();
  assert.equal(fakeIssue(shop, n).state, 'open');
  assert.match(shop.comments.filter((c) => c.issue === n).at(-1)!.body, /Regressed in SheepTrack: the error happened again in version `1\.3\.0`/);
});

test('R3 auto create: only errors past the threshold and seen after activation, at most 10 per project per run', async () => {
  const p = await newProject('gh-auto');
  const repo = gh.addRepo(`acme/auto-${randomUUID().slice(0, 8)}`);
  await ingest(p, 'auto old one', '1.0.0', 3);
  await h.owner.query(`UPDATE issues SET last_seen = now() - interval '1 day', first_seen = now() - interval '1 day' WHERE project_id = $1`, [p.id]);
  await connect(p.id, { repo: repo.full_name, token: 'good-token', autoIssues: true, autoThreshold: 2 });
  for (let k = 0; k < 12; k++) await ingest(p, `auto burst ${String(k).padStart(2, '0')}`, '1.0.0', 2);
  await ingest(p, 'auto below threshold', '1.0.0', 1);
  await svc.reconcile();
  assert.equal(created(repo), 10, 'ten per run');
  await svc.reconcile();
  assert.equal(created(repo), 12);
  const rows = await issues(p.id);
  assert.equal(rows.find((r) => r.title.includes('auto old one')).githubState, null, 'the backlog before activation never floods');
  assert.equal(rows.find((r) => r.title.includes('auto below threshold')).githubState, null);
  await svc.reconcile();
  assert.equal(created(repo), 12, 'nothing created twice');
});

test('R8 bad token later: lastError, project skipped 10 min; rate limit: paused until the reset', async () => {
  const p = await newProject('gh-r8');
  const repo = gh.addRepo(`acme/r8-${randomUUID().slice(0, 8)}`);
  await connect(p.id, { repo: repo.full_name, token: 'good-token', autoIssues: true, autoThreshold: 1 });
  await ingest(p, 'r8 boom');
  gh.force({ path: new RegExp(`^/repos/${repo.full_name}/issues$`), status: 401 });
  await svc.reconcile();
  let l = await link(p.id);
  assert.match(l.last_error, /refused the token/);
  assert.ok(l.paused_until > new Date(Date.now() + 9 * 60_000));
  assert.equal((await settings(p.id)).lastError, l.last_error, 'shown in the settings');
  const calls = gh.calls.length;
  await svc.reconcile();
  assert.equal(gh.calls.length, calls, 'skipped while paused');
  assert.equal(created(repo), 0);

  // Saving the token again clears the error and the pause.
  await connect(p.id, { repo: repo.full_name, token: 'good-token' });
  l = await link(p.id);
  assert.equal(l.last_error, null);
  assert.equal(l.paused_until, null);
  const reset = Math.floor(Date.now() / 1000) + 3600;
  gh.force({ path: new RegExp(`^/repos/${repo.full_name}/issues$`), status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } });
  await svc.reconcile();
  l = await link(p.id);
  assert.equal(l.paused_until.getTime(), reset * 1000);
  assert.equal(l.last_error, null, 'a rate limit is not a permission error');
  assert.equal((await issueOf(p.id, 'r8 boom')).githubState, null, 'claim released, retried after the reset');
  await h.owner.query('UPDATE github_links SET paused_until = NULL WHERE project_id = $1', [p.id]);
  gh.force({ path: new RegExp(`^/repos/${repo.full_name}/issues$`), status: 502 });
  await svc.reconcile();
  l = await link(p.id);
  assert.equal(l.paused_until, null, '5xx: no pause');
  assert.equal((await issueOf(p.id, 'r8 boom')).githubState, 'pending', '5xx: the claim stays (GitHub may have created it)');
  await svc.reconcile();
  assert.equal(created(repo), 0, 'not retried while the claim is fresh');
  await h.owner.query(`UPDATE issues SET github_claimed_at = now() - interval '6 minutes' WHERE project_id = $1`, [p.id]);
  await svc.reconcile();
  assert.equal(created(repo), 1, 'stale claim: marker scan, then one creation');
});

test('R9 GitHub issue deleted: marked gone, never recreated by the job, the button works again; repo gone → R8', async () => {
  const p = await newProject('gh-r9');
  const repo = gh.addRepo(`acme/r9-${randomUUID().slice(0, 8)}`);
  await connect(p.id, { repo: repo.full_name, token: 'good-token', autoIssues: true, autoThreshold: 1 });
  await ingest(p, 'r9 boom');
  await svc.reconcile();
  const i = await issueOf(p.id, 'r9 boom');
  assert.equal(i.githubState, 'open');
  fakeIssue(repo, i.githubIssueNumber).deleted = true;
  await A.client.req('PATCH', `/api/v1/projects/${p.id}/issues/${i.id}`, { status: 'resolved' });
  await svc.reconcile();
  assert.equal((await issueOf(p.id, 'r9 boom')).githubState, 'gone');
  await A.client.req('PATCH', `/api/v1/projects/${p.id}/issues/${i.id}`, { status: 'open' });
  await svc.reconcile();
  assert.equal(created(repo), 1, 'gone is never recreated automatically');
  const r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(r.status, 200);
  assert.equal(r.json.githubState, 'open');
  assert.equal(created(repo), 2, 'the button recreates it');

  // A 404 on the issue while the repo itself is gone: a project failure, not a gone issue.
  await A.client.req('PATCH', `/api/v1/projects/${p.id}/issues/${i.id}`, { status: 'ignored' });
  gh.repos.delete(repo.full_name.toLowerCase());
  await svc.reconcile();
  assert.equal((await issueOf(p.id, 'r9 boom')).githubState, 'open');
  assert.match((await link(p.id)).last_error, /not found/i);
});

test('R12 crash after create: a stale pending claim finds the issue by its marker instead of creating a second one', async () => {
  const p = await newProject('gh-r12');
  const repo = gh.addRepo(`acme/r12-${randomUUID().slice(0, 8)}`);
  await connect(p.id, { repo: repo.full_name, token: 'good-token' });
  await ingest(p, 'r12 boom');
  const i = await issueOf(p.id, 'r12 boom');
  gh.force({ method: 'POST', path: /\/issues$/, drop: true }); // created on GitHub, answer lost
  const r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(r.status, 502);
  assert.equal(created(repo), 1);
  assert.equal((await issueOf(p.id, 'r12 boom')).githubState, 'pending', 'kept: the issue may exist');
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).status, 409, 'fresh claim: busy');
  await h.owner.query(`UPDATE issues SET github_claimed_at = now() - interval '6 minutes' WHERE id = $1`, [i.id]);
  const again = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.githubIssueNumber, 1);
  assert.equal(created(repo), 1, 'reused, not recreated');
});

test('5xx on create: the claim stays pending (the issue may exist), and the stale retry creates exactly one', async () => {
  const p = await newProject('gh-5xx');
  const repo = gh.addRepo(`acme/five-${randomUUID().slice(0, 8)}`);
  await connect(p.id, { repo: repo.full_name, token: 'good-token' });
  await ingest(p, 'five boom');
  const i = await issueOf(p.id, 'five boom');
  gh.force({ method: 'POST', path: /\/issues$/, status: 502 });
  const r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(r.status, 502);
  assert.match(r.json.message, /may still appear/);
  assert.equal((await issueOf(p.id, 'five boom')).githubState, 'pending', 'kept: GitHub may have created it');
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).status, 409, 'busy while fresh');
  await h.owner.query(`UPDATE issues SET github_claimed_at = now() - interval '6 minutes' WHERE id = $1`, [i.id]);
  const again = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  assert.equal(again.status, 200, again.text);
  assert.equal(created(repo), 1);
});

test('sync run: one issue GitHub refuses does not block the others; a project-wide refusal still pauses the project', async () => {
  const p = await newProject('gh-perissue');
  const repo = gh.addRepo(`acme/per-${randomUUID().slice(0, 8)}`);
  await connect(p.id, { repo: repo.full_name, token: 'good-token', autoIssues: true, autoThreshold: 1 });
  await ingest(p, 'per first', '1.0.0', 3); // highest count: tried first
  await ingest(p, 'per second', '1.0.0', 2);
  gh.force({ method: 'POST', path: /\/issues$/, status: 422 });
  await svc.reconcile();
  assert.equal(created(repo), 1, 'the second one was still created');
  assert.equal((await issueOf(p.id, 'per first')).githubState, null, 'refused one released, retried next run');
  assert.equal((await issueOf(p.id, 'per second')).githubState, 'open');
  assert.equal((await link(p.id)).paused_until, null, 'a per-issue refusal does not pause the project');
  await svc.reconcile();
  assert.equal(created(repo), 2);
});

test('renamed or transferred repo: deliveries matched on the repo id, the new name is taken; another repo id changes nothing', async () => {
  const p = await newProject('gh-rename');
  const from = `acme/old-${randomUUID().slice(0, 8)}`, to = `newowner/new-${randomUUID().slice(0, 8)}`;
  const repo = gh.addRepo(from);
  const { webhookSecret: secret } = (await connect(p.id, { repo: from, token: 'good-token' })).json;
  await ingest(p, 'rename boom');
  const i = await issueOf(p.id, 'rename boom');
  const n = (await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).json.githubIssueNumber;
  const stranger = gh.addRepo(`acme/stranger-${randomUUID().slice(0, 8)}`);
  // Same name, other id (e.g. a hook copied onto another repo that took the old name): ignored.
  assert.equal((await deliver(p.id, 'issues', { action: 'closed', issue: { number: n }, repository: { ...repoRef(stranger), full_name: from } }, secret)).status, 204);
  assert.equal((await issueOf(p.id, 'rename boom')).status, 'open');
  gh.renameRepo(from, to);
  assert.equal((await deliver(p.id, 'issues', { action: 'closed', issue: { number: n }, repository: repoRef(repo) }, secret)).status, 204);
  assert.equal((await issueOf(p.id, 'rename boom')).status, 'resolved', 'applied despite the new name');
  const s = await settings(p.id);
  assert.equal(s.repo, to);
  assert.equal(s.htmlUrl, repo.html_url);
});

test('repo recreated under the same name: GitHub reuses #1, the dead link is dropped instead of a 500', async () => {
  const p = await newProject('gh-reuse');
  const name = `acme/reuse-${randomUUID().slice(0, 8)}`;
  gh.addRepo(name);
  await connect(p.id, { repo: name, token: 'good-token' });
  await ingest(p, 'reuse first');
  await ingest(p, 'reuse second');
  const first = await issueOf(p.id, 'reuse first'), second = await issueOf(p.id, 'reuse second');
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${first.id}/github`)).json.githubIssueNumber, 1);
  gh.addRepo(name); // deleted and recreated: numbering starts again
  const r = await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${second.id}/github`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.githubIssueNumber, 1);
  const old = await issueOf(p.id, 'reuse first');
  assert.equal(old.githubIssueNumber, null);
  assert.equal(old.githubState, 'gone', 'its GitHub issue is gone with the old repo');
});

test('R7 release webhook: annotation once; drafts ignored', async () => {
  const p = await newProject('gh-r7');
  const repo = gh.addRepo(`acme/r7-${randomUUID().slice(0, 8)}`);
  const { webhookSecret: secret } = (await connect(p.id, { repo: repo.full_name, token: 'good-token' })).json;
  const rel = { action: 'published', release: { id: 77, tag_name: 'v3.0.0', draft: false, published_at: new Date().toISOString() }, repository: repoRef(repo) };
  assert.equal((await deliver(p.id, 'release', rel, secret)).status, 204);
  assert.equal((await deliver(p.id, 'release', rel, secret)).status, 204);
  await deliver(p.id, 'release', { ...rel, release: { ...rel.release, id: 78, tag_name: 'v3.1.0', draft: true } }, secret);
  await deliver(p.id, 'release', { ...rel, action: 'created', release: { ...rel.release, id: 79, tag_name: 'v3.2.0' } }, secret);
  const notes = (await A.client.req('GET', `/api/v1/projects/${p.id}/annotations`)).json;
  assert.deepEqual(notes.map((a: any) => a.text), ['Release v3.0.0']);
});

test('R10 repo changed: every issue link cleared and autoSince reset; disconnect removes the link and is audited', async () => {
  const p = await newProject('gh-r10');
  await connect(p.id, { repo: 'acme/shop', token: 'good-token', autoIssues: true });
  await ingest(p, 'r10 boom');
  const i = await issueOf(p.id, 'r10 boom');
  await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`);
  const since = (await settings(p.id)).autoSince;
  await new Promise((ok) => setTimeout(ok, 20));
  const noToken = await connect(p.id, { repo: 'acme/other' });
  assert.equal(noToken.status, 400, 'the saved token is not pointed at another repo');
  assert.match(noToken.json.message, /Enter the token again/);
  assert.equal((await settings(p.id)).repo, 'acme/shop', 'nothing changed');
  const r = await connect(p.id, { repo: 'acme/other', token: 'good-token' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.repo, 'acme/other');
  assert.ok(new Date(r.json.autoSince) > new Date(since));
  const row = await issueOf(p.id, 'r10 boom');
  assert.deepEqual([row.githubIssueNumber, row.githubIssueUrl, row.githubState], [null, null, null]);

  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p.id}/github`)).status, 204);
  assert.equal(await link(p.id), undefined);
  const s = await settings(p.id);
  assert.equal(s.repo, null);
  assert.equal(s.webhookSecret, null);
  const proj = (await A.client.req('GET', '/api/v1/projects')).json.find((x: any) => x.id === p.id);
  assert.equal(proj.githubRepo, null);
  assert.equal((await A.client.req('POST', `/api/v1/projects/${p.id}/issues/${i.id}/github`)).status, 400, 'no repo: no GitHub control');
  const actions = (await h.owner.query(`SELECT action FROM audit_log WHERE target = $1 AND action LIKE 'github.%' ORDER BY ts`, [p.id])).rows.map((x) => x.action);
  assert.deepEqual(actions, ['github.connect', 'github.connect', 'github.disconnect']);
});

// ---------- suspect commit ----------

const sha = (n: number) => n.toString(16).padStart(40, '0');
const range = (startingLine: number, endingLine: number, n: number, login: string | null = 'octocat', message = `fix: change ${n}\n\nlong body`) =>
  ({ startingLine, endingLine, sha: sha(n), message, date: '2026-11-20T10:00:00Z', login });
const graphqlCalls = () => gh.calls.filter((c) => c.path === '/graphql').length;
const ingestStack = (p: { publicKey: string }, message: string, stack: string | undefined, release: string | undefined) => new Client(h.base).req('POST', '/i/v1/events', {
  api_key: p.publicKey, sent_at: '',
  batch: [{ id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'u1', session_id: `ses_${randomUUID()}`,
    props: { type: 'TypeError', message, fingerprint: `fp-${message}`, ...(stack ? { stack } : {}), ...(release ? { release } : {}) } }],
});
const suspect = (pid: string, id: string) => A.client.req('GET', `/api/v1/projects/${pid}/issues/${id}/suspect-commit`);
const frames = (...f: string[]) => `TypeError: boom\n${f.map((x) => `    at ${x}`).join('\n')}`;

test('suspect commit: blame of the top in-app frame at the release tag, public data only, cached, one GitHub call for concurrent reads', async () => {
  const p = await newProject('gh-suspect');
  const repo = gh.addRepo('acme/suspect', { private: false });
  repo.blame.set('v1.0.0:web/src/app/checkout.ts', [range(1, 9, 1), range(10, 20, 2, 'alice'), range(21, 30, 3, null)]);
  await connect(p.id, { repo: 'acme/suspect', token: 'good-token', sourceRoot: 'web', tagPrefix: 'v' });
  // node_modules and URL frames are skipped: the first frame inside the app is blamed.
  await ingestStack(p, 'suspect one', frames('a (node_modules/lib/index.js:5:5)', 'b (https://cdn.example.com/x.js:1:1)', 'c (src/app/checkout.ts:10:3)', 'd (src/app/other.ts:1:1)'), '1.0.0');
  const i = await issueOf(p.id, 'suspect one');
  const before = graphqlCalls();
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => suspect(p.id, i.id)));
  assert.equal(graphqlCalls() - before, 1, 'five readers at once make one GitHub call');
  for (const r of rs) assert.deepEqual(r.json, {
    commit: { sha: sha(2), authorLogin: 'alice', message: 'fix: change 2', committedAt: '2026-11-20T10:00:00.000Z', url: `https://github.example.test/acme/suspect/commit/${sha(2)}` },
    reason: null, frame: { path: 'web/src/app/checkout.ts', line: 10, ref: 'v1.0.0' },
  });
  assert.doesNotMatch(JSON.stringify(rs[0].json), /@[a-z]+\./i, 'no e-mail anywhere');
  const again = await suspect(p.id, i.id);
  assert.equal(again.json.commit.sha, sha(2));
  assert.equal(graphqlCalls() - before, 1, 'second read served from the cache');
  const row = (await h.owner.query('SELECT found, expires_at FROM github_blame_cache WHERE project_id = $1', [p.id])).rows;
  assert.equal(row.length, 1);
  assert.ok(row[0].found);

  // An expired row is read again from GitHub.
  await h.owner.query(`UPDATE github_blame_cache SET expires_at = now() - interval '1 second' WHERE project_id = $1`, [p.id]);
  repo.blame.set('v1.0.0:web/src/app/checkout.ts', [range(1, 30, 4)]);
  assert.equal((await suspect(p.id, i.id)).json.commit.sha, sha(4));
  assert.equal(graphqlCalls() - before, 2);
  assert.equal((await h.owner.query('SELECT count(*)::int AS n FROM github_blame_cache WHERE project_id = $1', [p.id])).rows[0].n, 1, 'the row is replaced, not doubled');
});

test('suspect commit: author without a GitHub login, first and last line of a range, a line past the file, a missing file or tag', async () => {
  const p = await newProject('gh-suspect-edges');
  const repo = gh.addRepo('acme/suspect-edges', { private: false });
  repo.blame.set('v2.0.0:src/a.ts', [range(1, 5, 5, null), range(6, 8, 6, 'bob')]);
  await connect(p.id, { repo: 'acme/suspect-edges', token: 'good-token', tagPrefix: 'v' });
  const check = async (msg: string, stack: string | undefined, release: string | undefined) => {
    await ingestStack(p, msg, stack, release);
    return (await suspect(p.id, (await issueOf(p.id, msg)).id)).json;
  };
  const first = await check('edge first', frames('f (src/a.ts:1:1)'), '2.0.0');
  assert.equal(first.commit.sha, sha(5)); assert.equal(first.commit.authorLogin, null);
  assert.equal((await check('edge last range end', frames('f (src/a.ts:5:1)'), '2.0.0')).commit.sha, sha(5));
  assert.equal((await check('edge next range start', frames('f (src/a.ts:6:1)'), '2.0.0')).commit.sha, sha(6));
  assert.equal((await check('edge last line', frames('f (src/a.ts:8:1)'), '2.0.0')).commit.sha, sha(6));
  const past = await check('edge past end', frames('f (src/a.ts:9:1)'), '2.0.0');
  assert.deepEqual([past.commit, past.reason], [null, 'not_found']);
  assert.equal((await check('edge no file', frames('f (src/missing.ts:1:1)'), '2.0.0')).reason, 'not_found');
  assert.equal((await check('edge no tag', frames('f (src/a.ts:1:1)'), '9.9.9')).reason, 'not_found');
  assert.equal((await check('edge only deps', frames('f (node_modules/x/y.js:1:1)', 'g (https://cdn.example.com/a.js:1:1)'), '2.0.0')).reason, 'no_frame');
  assert.equal((await check('edge no release', frames('f (src/a.ts:1:1)'), undefined)).reason, 'no_release');
  assert.equal((await check('edge no stack', undefined, '2.0.0')).reason, 'no_release');
  assert.equal((await check('edge odd release', frames('f (src/a.ts:1:1)'), '2.0.0~1')).reason, 'no_frame', 'revision syntax in a release is never sent to GitHub');
  assert.equal((await check('edge dotdot', frames('f (src/../etc/passwd:1:1)'), '2.0.0')).reason, 'no_frame', 'a path climbing in the middle is no repo path');
  assert.equal((await check('edge relative', frames('f (../../src/missing2.ts:1:1)'), '2.0.0')).reason, 'not_found', 'leading ../ is the build output folder: the repo path follows');
  // A miss is remembered for a short while only.
  const msg = 'edge past end', n = graphqlCalls();
  await suspect(p.id, (await issueOf(p.id, msg)).id);
  assert.equal(graphqlCalls(), n, 'a miss is cached');
  const miss = (await h.owner.query('SELECT expires_at - now() AS left FROM github_blame_cache WHERE project_id = $1 AND NOT found LIMIT 1', [p.id])).rows[0];
  assert.ok(miss.left.minutes <= 10 && !miss.left.hours && !miss.left.days, 'short expiry for a miss');
  // The sha release is used as it is.
  repo.blame.set(`${sha(7)}:src/a.ts`, [range(1, 3, 8)]);
  assert.equal((await check('edge sha release', frames('f (src/a.ts:2:1)'), sha(7))).commit.sha, sha(8));
});

test('suspect commit: not linked, unknown issue, role and tenant checks', async () => {
  const p = await newProject('gh-suspect-roles');
  await ingestStack(p, 'roles boom', frames('f (src/a.ts:1:1)'), '1.0.0');
  const i = await issueOf(p.id, 'roles boom');
  assert.equal((await suspect(p.id, i.id)).json.reason, 'not_linked');
  assert.equal((await suspect(p.id, randomUUID())).status, 404);
  assert.equal((await suspect(p.id, 'nope')).status, 404);
  const B = await signup(h.base, 'github-foreign');
  assert.equal((await B.client.req('GET', `/api/v1/projects/${p.id}/issues/${i.id}/suspect-commit`)).status, 404, 'another organization sees nothing');
});

test('suspect commit: rate limit and refused token pause the project; cached answers still served, GitHub not asked while paused', async () => {
  const p = await newProject('gh-suspect-pause');
  const repo = gh.addRepo('acme/suspect-pause', { private: false });
  repo.blame.set('v1.0.0:src/a.ts', [range(1, 9, 9)]);
  await connect(p.id, { repo: 'acme/suspect-pause', token: 'good-token', tagPrefix: 'v' });
  await ingestStack(p, 'pause cached', frames('f (src/a.ts:1:1)'), '1.0.0');
  await ingestStack(p, 'pause fresh', frames('f (src/a.ts:2:1)'), '1.0.0');
  const cached = await issueOf(p.id, 'pause cached'), fresh = await issueOf(p.id, 'pause fresh');
  assert.equal((await suspect(p.id, cached.id)).json.commit.sha, sha(9));

  const reset = Math.floor(Date.now() / 1000) + 3600;
  gh.force({ path: /^\/graphql$/, status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } });
  const limited = await suspect(p.id, fresh.id);
  assert.equal(limited.status, 200);
  assert.deepEqual([limited.json.commit, limited.json.reason], [null, 'paused']);
  assert.equal(new Date((await link(p.id)).paused_until).getTime(), reset * 1000, 'paused until the reset');
  const n = graphqlCalls();
  assert.equal((await suspect(p.id, fresh.id)).json.reason, 'paused');
  assert.equal(graphqlCalls(), n, 'no call while paused');
  assert.equal((await suspect(p.id, cached.id)).json.commit.sha, sha(9), 'a cached answer is still served');

  await h.owner.query('UPDATE github_links SET paused_until = NULL WHERE project_id = $1', [p.id]);
  gh.force({ path: /^\/graphql$/, status: 401 });
  assert.equal((await suspect(p.id, fresh.id)).json.reason, 'paused');
  const l = await link(p.id);
  assert.match(l.last_error, /refused the token/);
  assert.ok(new Date(l.paused_until) > new Date(), 'auth failure pause');

  await h.owner.query('UPDATE github_links SET paused_until = NULL, last_error = NULL WHERE project_id = $1', [p.id]);
  gh.force({ path: /^\/graphql$/, status: 502 });
  const down = await suspect(p.id, fresh.id);
  assert.deepEqual([down.status, down.json.reason], [200, 'unavailable']);
  assert.equal((await link(p.id)).paused_until, null, 'a 5xx does not pause the project');
  assert.equal((await suspect(p.id, fresh.id)).json.commit.sha, sha(9), 'and the next read works; nothing was cached for the failure');
});

test('suspect commit: a GraphQL rate limit (answered 200) pauses the project; disconnecting and changing repo drop the cache', async () => {
  const p = await newProject('gh-suspect-gql');
  const repo = gh.addRepo('acme/suspect-gql', { private: false });
  repo.blame.set('v1.0.0:src/a.ts', [range(1, 9, 10)]);
  await connect(p.id, { repo: 'acme/suspect-gql', token: 'good-token', tagPrefix: 'v' });
  await ingestStack(p, 'gql boom', frames('f (src/a.ts:1:1)'), '1.0.0');
  const i = await issueOf(p.id, 'gql boom');
  gh.failGraphql('RATE_LIMITED');
  assert.equal((await suspect(p.id, i.id)).json.reason, 'paused');
  assert.ok(new Date((await link(p.id)).paused_until) > new Date());
  await h.owner.query('UPDATE github_links SET paused_until = NULL WHERE project_id = $1', [p.id]);
  assert.equal((await suspect(p.id, i.id)).json.commit.sha, sha(10));
  const cached = async () => (await h.owner.query('SELECT count(*)::int AS n FROM github_blame_cache WHERE project_id = $1', [p.id])).rows[0].n;
  assert.equal(await cached(), 1);
  const other2 = gh.addRepo('acme/suspect-gql2', { private: false });
  other2.blame.set('v1.0.0:src/a.ts', [range(1, 9, 11)]);
  assert.equal((await connect(p.id, { repo: 'acme/suspect-gql2', token: 'good-token' })).status, 200);
  assert.equal(await cached(), 0, 'another repo: nothing of the old one is kept');
  assert.equal((await suspect(p.id, i.id)).json.commit.sha, sha(11));
  assert.equal(await cached(), 1);
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${p.id}/github`)).status, 204);
  assert.equal(await cached(), 0, 'disconnect clears it');
  assert.equal((await suspect(p.id, i.id)).json.reason, 'not_linked');
});
