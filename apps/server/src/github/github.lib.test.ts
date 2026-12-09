import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GithubClient, GithubError, rateLimitReset, REPO_RE } from './github.client.js';
import { buildIssue, issueMarker, MAX_BODY, normalizeSourceRoot, parseWebhookBody, releaseAnnotation, signGithubPayload, stateComment, suspectTarget, repoPath, verifyGithubSignature, wantedState } from './github.lib.js';

test('webhook signature: valid, tampered, wrong secret, malformed, missing, empty secret', () => {
  const body = Buffer.from('{"action":"closed"}'), secret = 'whsec';
  const sig = signGithubPayload(body, secret);
  assert.equal(verifyGithubSignature(body, sig, secret), true);
  assert.equal(verifyGithubSignature(Buffer.from('{"action":"reopened"}'), sig, secret), false, 'tampered body');
  assert.equal(verifyGithubSignature(body, sig, 'other'), false, 'wrong secret');
  assert.equal(verifyGithubSignature(body, sig.replace('sha256=', 'sha1='), secret), false, 'other scheme');
  assert.equal(verifyGithubSignature(body, `${sig}00`, secret), false, 'longer digest');
  assert.equal(verifyGithubSignature(body, 'sha256=zz', secret), false, 'not hex');
  assert.equal(verifyGithubSignature(body, 'sha256=', secret), false, 'empty digest');
  assert.equal(verifyGithubSignature(body, undefined, secret), false);
  assert.equal(verifyGithubSignature(body, signGithubPayload(body, ''), ''), false, 'no secret never verifies');
  assert.equal(verifyGithubSignature(Buffer.alloc(0), signGithubPayload('', secret), secret), true, 'empty body still signed');
});

test('webhook body: JSON, form-encoded payload=, form without payload, broken JSON', () => {
  const json = { action: 'published', release: { tag_name: 'v1 & 2 + é' } };
  assert.deepEqual(parseWebhookBody(Buffer.from(JSON.stringify(json)), 'application/json'), json);
  assert.deepEqual(parseWebhookBody(Buffer.from(`payload=${encodeURIComponent(JSON.stringify(json))}`), 'application/x-www-form-urlencoded'), json);
  assert.deepEqual(parseWebhookBody(Buffer.from(JSON.stringify(json)), undefined), json, 'no content type: JSON');
  assert.throws(() => parseWebhookBody(Buffer.from('other=1'), 'application/x-www-form-urlencoded'));
  assert.throws(() => parseWebhookBody(Buffer.from('{'), 'application/json'));
});

const issue = {
  id: '0b8f2c1e-1111-4222-8333-944455556666', orgId: '1b8f2c1e-1111-4222-8333-944455556666', projectId: '2b8f2c1e-1111-4222-8333-944455556666',
  title: 'Token invalide pour jane@example.com', count: 12n, firstSeen: new Date('2026-12-01T10:00:00Z'), lastSeen: new Date('2026-12-02T10:00:00Z'),
  lastVersion: '1.4.0', message: 'Token invalide pour jane@example.com, ping @octocat #12', stack: 'Error: x\n    at f (webpack://app/src/a.ts:12:3)',
};

test('issue text: redacted title, message and stack; marker and link keep their ids; mentions fenced', () => {
  const { title, body } = buildIssue(issue, 'https://track.example.com');
  assert.equal(title, 'Token invalide pour [email]');
  assert.ok(body.startsWith(issueMarker(issue.id)), 'marker first and intact');
  assert.ok(body.includes(`https://track.example.com/errors/${issue.id}?org=${issue.orgId}&project=${issue.projectId}`), 'link back keeps the ids');
  assert.ok(!body.includes('jane@example.com'));
  assert.match(body, /```text\nToken invalide pour \[email\], ping @octocat #12\n```/, 'message inside a code fence');
  assert.ok(body.includes('at f (webpack://app/src/a.ts:12:3)'));
  assert.ok(body.includes('- Occurrences: 12') && body.includes('`1.4.0`'));
});

test('issue text: a stack holding backticks cannot close its fence; a huge stack is cut, the body stays under the cap with the marker', () => {
  const ticks = buildIssue({ ...issue, stack: 'a ```` b ``` c' }, 'https://x').body;
  assert.ok(ticks.includes('````text\na ``` b ``` c\n````'), 'runs of 4+ shrunk to 3, fence longer than the longest run');
  // A huge run would otherwise make the fence as long as the stack itself, after the size check (a ~179k body, GitHub 422).
  for (const field of ['stack', 'message'] as const) {
    const b = buildIssue({ ...issue, [field]: '`'.repeat(70_000) }, 'https://x').body;
    assert.ok(b.length <= MAX_BODY, `${field} of 70k backticks: body ${b.length}`);
    assert.ok(!b.includes('`````'), 'fence stays at most four backticks');
  }
  const big = buildIssue({ ...issue, stack: '    at f (webpack://app/src/a.ts:12:3)\n'.repeat(5000) }, 'https://x').body;
  assert.ok(big.length <= MAX_BODY, `${big.length} > ${MAX_BODY}`);
  assert.ok(big.startsWith(issueMarker(issue.id)) && big.includes('\n…\n'));
  for (const n of [MAX_BODY - 1000, MAX_BODY, MAX_BODY + 1]) {
    const b = buildIssue({ ...issue, stack: 'ab cd\n'.repeat(Math.ceil(n / 6)).slice(0, n) }, 'https://x').body;
    assert.ok(b.length <= MAX_BODY, `stack of ${n}: body ${b.length}`);
  }
  // One crafted 200 000-character "word": redact() used to rescan it from every position (about 35 s).
  const t0 = Date.now();
  const word = buildIssue({ ...issue, message: 'm'.repeat(200_000), stack: 'x'.repeat(200_000), title: 't'.repeat(200_000) }, 'https://x');
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  assert.ok(word.body.length <= MAX_BODY && word.title.length <= 250);
  assert.ok(word.body.includes('[redacted]') && !word.body.includes('m'.repeat(300)), 'a long run is replaced whole');
  // Cutting a long run used to leave the end of an e-mail behind ('jane@exampl'): the whole run goes.
  const mail = buildIssue({ ...issue, message: `${'a'.repeat(245)}jane@example.com`, stack: `at ${'b'.repeat(300)}.jane@example.com` }, 'https://x').body;
  assert.ok(!/jane|exampl/.test(mail), mail);
  const none = buildIssue({ ...issue, stack: null, message: null, lastVersion: null, title: '   ' }, 'https://x');
  assert.equal(none.title, 'Error', 'empty title falls back');
  assert.ok(!none.body.includes('Stack trace') && !none.body.includes('Latest version'));
  assert.equal(buildIssue({ ...issue, title: 'a\nb'.repeat(400) }, 'https://x').title.length, 250);
});

test('wanted GitHub state and comments', () => {
  assert.deepEqual(['open', 'regressed', 'resolved', 'ignored'].map(wantedState), ['open', 'open', 'closed', 'closed']);
  assert.match(stateComment('regressed', '1.5.0', '1.4.0'), /version `1\.5\.0`/);
  assert.match(stateComment('resolved', '1.5.0', '1.4.0'), /`1\.4\.0`/);
  assert.equal(stateComment('resolved', null, null), 'Resolved in SheepTrack.');
  assert.equal(stateComment('ignored', null, null), 'Ignored in SheepTrack.');
  assert.equal(stateComment('open', null, null), 'Reopened in SheepTrack.');
  assert.ok(!stateComment('regressed', '1`2\n3', null).includes('\n'), 'client version cannot break the comment');
});

test('release annotation: published only, deduplicated by id, bad dates ignored', () => {
  assert.deepEqual(releaseAnnotation({ id: 7, tag_name: 'v1.4.0', draft: false, published_at: '2026-12-01T10:00:00Z' }),
    { ts: new Date('2026-12-01T10:00:00Z'), text: 'Release v1.4.0', externalId: 'github-release:7' });
  assert.equal(releaseAnnotation({ id: 7, tag_name: 'v1', draft: true, published_at: '2026-12-01T10:00:00Z' }), null);
  assert.equal(releaseAnnotation({ id: 7, tag_name: 'v1', draft: false, published_at: null }), null);
  assert.equal(releaseAnnotation({ id: 7, tag_name: 'v1', draft: false, published_at: 'nope' }), null);
  assert.equal(releaseAnnotation({ id: 7, tag_name: '', draft: false, published_at: '2026-12-01T10:00:00Z' }), null);
});

test('source root normalization', () => {
  assert.equal(normalizeSourceRoot(''), '');
  assert.equal(normalizeSourceRoot(undefined), '');
  assert.equal(normalizeSourceRoot('/web/'), 'web/');
  assert.equal(normalizeSourceRoot('apps\\web'), 'apps/web/');
  assert.equal(normalizeSourceRoot('  /  '), '');
});

test('repo names: owner/repo only, no path climbing out of /repos', () => {
  for (const ok of ['acme/shop', 'a/b', 'my-org/repo.js', 'ghe_user/x_y', 'o/.github']) assert.ok(REPO_RE.test(ok), ok);
  for (const bad of ['acme', 'acme/', '/shop', 'a/b/c', 'a/..', 'a/.', '../x', 'a b/c', 'a/b?x', 'a/b#c', '-a/b', 'a/' + 'r'.repeat(101)]) assert.ok(!REPO_RE.test(bad), bad);
  assert.throws(() => new GithubClient('t', 'a/..'), GithubError);
});

test('rate limit reset: retry-after seconds, else x-ratelimit-reset epoch seconds, else nothing', () => {
  const now = 1_700_000_000_000;
  assert.equal(rateLimitReset(new Headers({ 'retry-after': '30' }), now)?.getTime(), now + 30_000);
  assert.equal(rateLimitReset(new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000600' }), now)?.getTime(), 1_700_000_600_000);
  assert.equal(rateLimitReset(new Headers({ 'x-ratelimit-remaining': '0' }), now)?.getTime(), now + 60_000);
  assert.equal(rateLimitReset(new Headers({ 'x-ratelimit-remaining': '12' }), now), undefined, 'a plain 403 is a permission error');
  assert.equal(rateLimitReset(new Headers(), now), undefined);
});

test('suspect target: first in-app frame, source folder and tag prefix, sha release, refusals', () => {
  const gh = { sourceRoot: 'web/', tagPrefix: 'v' };
  const stack = (...f: string[]) => f.map((x) => `    at ${x}`).join('\n');
  assert.deepEqual(suspectTarget(stack('a (node_modules/x/i.js:1:1)', 'b (https://cdn/x.js:1:1)', 'c (webpack:///./src/app.ts:12:3)'), '1.2.0', gh), { ref: 'v1.2.0', path: 'web/src/app.ts', line: 12 });
  assert.deepEqual(suspectTarget('    at f (src/a.ts:7:1)', 'abcdef1', { sourceRoot: '', tagPrefix: 'v' }), { ref: 'abcdef1', path: 'src/a.ts', line: 7 }, 'a sha is a ref as it is');
  assert.deepEqual(suspectTarget('    at f (src/a.ts:7:1)', '20261206', { sourceRoot: '', tagPrefix: 'v' }), { ref: 'v20261206', path: 'src/a.ts', line: 7 }, 'all digits: a version');
  assert.deepEqual(suspectTarget('f@src/a.ts:3:9', '1.0', { sourceRoot: '', tagPrefix: '' }), { ref: '1.0', path: 'src/a.ts', line: 3 }, 'Firefox style');
  assert.equal(suspectTarget('    at f (src/a.ts:0:1)', '1.0', gh), null, 'line 0 is not a line');
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', '', gh), null);
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', 12, gh), null, 'release from the client may not be a string');
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', '1.0~2', gh), null, 'revision syntax');
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', 'a:b', gh), null);
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', '../x', { sourceRoot: '', tagPrefix: '' }), null);
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', '-x', { sourceRoot: '', tagPrefix: '' }), null, 'leading dash');
  assert.equal(suspectTarget('    at f (src/a.ts:1:1)', 'x'.repeat(201), { sourceRoot: '', tagPrefix: '' }), null, 'ref too long');
  assert.ok(suspectTarget('    at f (src/a.ts:1:1)', 'x'.repeat(200), { sourceRoot: '', tagPrefix: '' }), 'ref at the limit');
  assert.equal(suspectTarget('', '1.0', gh), null, 'empty stack');
  assert.equal(suspectTarget('Error: boom\n    at com.x.Y.z(Y.kt:12)', '1.0', gh), null, 'no JS frame');
  assert.equal(suspectTarget('    at f (src/a\x01b.ts:1:1)', '1.0', gh), null, 'control character in a path');
  assert.deepEqual([repoPath('../../src/a.ts'), repoPath('/abs/a.ts'), repoPath('C:/a.ts'), repoPath('src/../a.ts'), repoPath('webpack://app/src/a.ts')], ['src/a.ts', null, null, null, 'src/a.ts']);
});

test('blame: GraphQL endpoint next to the REST base, range lookup, no e-mail kept, RATE_LIMITED mapped, refusals', async () => {
  const real = globalThis.fetch;
  const seen: string[] = [];
  let answer: unknown;
  globalThis.fetch = (async (url: string) => { seen.push(String(url)); return new Response(JSON.stringify(answer), { status: 200 }); }) as typeof fetch;
  const commit = (oid: string, login: string | null) => ({ oid, messageHeadline: 'fix: x', committedDate: '2026-11-20T10:00:00Z', url: 'https://h/c/' + oid, author: { user: login ? { login } : null, email: 'a@b.c', name: 'Real Name' } });
  const ranges = [{ startingLine: 1, endingLine: 3, commit: commit('a1b2c3d', 'alice') }, { startingLine: 4, endingLine: 4, commit: commit('b1b2c3d', null) }];
  try {
    answer = { data: { repository: { object: { blame: { ranges } } } } };
    const gh = new GithubClient('t', 'acme/shop', 'https://api.github.com');
    assert.deepEqual(await gh.blameLine('v1', 'a.ts', 3), { sha: 'a1b2c3d', authorLogin: 'alice', message: 'fix: x', committedAt: '2026-11-20T10:00:00Z', url: 'https://h/c/a1b2c3d' });
    assert.equal((await gh.blameLine('v1', 'a.ts', 4))?.authorLogin, null, 'no GitHub account: no login, and the git name or e-mail are not used');
    assert.equal(await gh.blameLine('v1', 'a.ts', 5), null, 'line past the last range');
    assert.equal(await gh.blameLine('v1', 'a.ts', 0), null);
    assert.ok(!JSON.stringify(await gh.blameLine('v1', 'a.ts', 1)).includes('a@b.c'));
    await new GithubClient('t', 'acme/shop', 'https://ghe.example.com/api/v3').blameLine('v1', 'a.ts', 1);
    await new GithubClient('t', 'acme/shop', 'http://127.0.0.1:4010').blameLine('v1', 'a.ts', 1);
    assert.deepEqual(seen.slice(-2), ['https://ghe.example.com/api/graphql', 'http://127.0.0.1:4010/graphql']);
    assert.equal(seen[0], 'https://api.github.com/graphql');
    answer = { data: { repository: { object: null } } };
    assert.equal(await gh.blameLine('nope', 'a.ts', 1), null, 'unknown ref');
    answer = { data: null, errors: [{ type: 'RATE_LIMITED', message: 'x' }] };
    await assert.rejects(gh.blameLine('v1', 'a.ts', 1), (e: GithubError) => e.rateLimited && e.status === 429 && !!e.resetAt);
    answer = { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] };
    await assert.rejects(gh.blameLine('v1', 'a.ts', 1), (e: GithubError) => e.status === 403 && !e.rateLimited);
    answer = { data: { repository: { object: { blame: { ranges: [{ startingLine: 1, endingLine: 9, commit: { oid: 'not a sha' } }] } } } } };
    assert.equal(await gh.blameLine('v1', 'a.ts', 1), null, 'a malformed answer is no answer');
    answer = undefined;
    assert.equal(await gh.blameLine('v1', 'a.ts', 1), null, 'an empty body is no answer');
  } finally { globalThis.fetch = real; }
});
