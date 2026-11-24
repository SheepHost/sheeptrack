// Issue grouping across deployments and regression rules, against the real stack (not run by the agent that wrote it: shared dev database).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, uuid7, type Harness } from './harness.js';

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let p: { id: string; publicKey: string };
const base = () => `/api/v1/projects/${p.id}`;
const post = (events: object[]) => new Client(h.base).req('POST', '/i/v1/events', { api_key: p.publicKey, sent_at: '', batch: events });
const err = (message: string, stack: string, release?: string, extra: object = {}) =>
  ({ id: uuid7(), event: '$error', ts: new Date().toISOString(), distinct_id: 'u1', session_id: `ses_${randomUUID()}`, props: { type: 'TypeError', message, stack, ...(release ? { release } : {}), ...extra } });
const issues = async () => (await A.client.req('GET', `${base()}/issues`)).json.items as { id: string; status: string; count: string; title: string; versions: string[] }[];
const issue = async (message: string) => (await issues()).find((i) => i.title.includes(message))!;

before(async () => {
  h = await start();
  A = await signup(h.base, 'issues-regr');
  p = (await A.client.req('POST', '/api/v1/projects', { name: 'regression' })).json;
});
after(() => h?.close());

// No client fingerprint: the server computes it, as for SDKs that do not send one.
const stack = (fn: string, file: string, pos: string) => `TypeError: boom\n    at ${fn} (https://shop.example.com/assets/${file}:${pos})`;

test('the same bug redeployed (new minified names, new bundle hashes, new positions) stays one issue', async () => {
  const msg = 'Cannot read properties of undefined (reading cart)';
  await post([err(msg, stack('Ut', 'index-Dk9HfQzL.js', '1:2345'))]);
  await post([err(msg, stack('e', 'index-BvX3Xq2P.js', '1:99876'))]);
  await post([err(msg, stack('xy', 'index-DkxHfQzL.js', '3:7'))]);
  const rows = (await issues()).filter((i) => i.title.includes('reading cart'));
  assert.equal(rows.length, 1, 'one issue for three builds');
  assert.equal(Number(rows[0].count), 3);
  // another file is another bug
  await post([err(msg, stack('Ut', 'checkout-Dk9HfQzL.js', '1:2345'))]);
  assert.equal((await issues()).filter((i) => i.title.includes('reading cart')).length, 2);
});

test('regression: only a strictly newer semver triplet reopens; build metadata and unversioned events do not', async () => {
  const msg = 'versioned failure';
  const s = stack('Ut', 'app-Dk9HfQzL.js', '1:1');
  await post([err(msg, s, '1.2.1')]);
  const id = (await issue(msg)).id;
  assert.equal((await A.client.req('PATCH', `${base()}/issues/${id}`, { status: 'resolved' })).json.resolvedVersion, '1.2.1');
  for (const release of ['1.2.0 (42)', '1.2.0+a1b2c3', '1.2.1 (7)', '1.2.1-beta.1', 'v1.2.1', '1.2']) {
    await post([err(msg, s, release)]);
    assert.equal((await issue(msg)).status, 'resolved', `${release} is not newer than 1.2.1`);
  }
  await post([err(msg, s)]); // no release at all
  assert.equal((await issue(msg)).status, 'resolved', 'unversioned event cannot reopen a versioned resolution');
  await post([err(msg, s, '1.2.2 (1)')]);
  assert.equal((await issue(msg)).status, 'regressed');
});

test('regression: an issue resolved without any version is not reopened by an unversioned event, only by a versioned one', async () => {
  const msg = 'never versioned';
  const s = stack('Ut', 'lib-Dk9HfQzL.js', '1:1');
  await post([err(msg, s)]);
  const id = (await issue(msg)).id;
  const r = await A.client.req('PATCH', `${base()}/issues/${id}`, { status: 'resolved' });
  assert.equal(r.json.resolvedVersion, null, 'nothing to pin');
  await post([err(msg, s)]);
  assert.equal((await issue(msg)).status, 'resolved', 'late/unversioned event: still resolved');
  await post([err(msg, s, '3.0.0')]);
  assert.equal((await issue(msg)).status, 'regressed', 'first known build after a version-less resolution');
});

test('st_version_gt in the database: build numbers, metadata, v prefix, missing components, unparseable values', async () => {
  const gt = async (a: string | null, b: string | null) => (await h.owner.query('SELECT st_version_gt($1::text, $2::text) AS r', [a, b])).rows[0].r as boolean;
  assert.equal(await gt('1.2.1', '1.2.0 (42)'), true);
  assert.equal(await gt('1.2.0 (42)', '1.2.1'), false);
  assert.equal(await gt('1.2.0+a1b2c3', '1.2.1'), false);
  assert.equal(await gt('1.10.0', '1.9.9'), true);
  assert.equal(await gt('v1.2.3', '1.2.2'), true);
  assert.equal(await gt('1.2', '1.2.0'), false);
  assert.equal(await gt('1.2.0', '1.2'), false);
  assert.equal(await gt('1.2.1-beta.1', '1.2.1'), false);
  assert.equal(await gt('99999999999999999999999999999999999999.0.0', '1.0.0'), true, 'huge component does not throw');
  assert.equal(await gt('nightly', '1.0.0'), false);
  assert.equal(await gt('1.0.0', 'a1b2c3'), false);
  assert.equal(await gt(null, '1.0.0'), false);
  assert.equal(await gt('1.0.0', null), false);
  assert.equal(await gt('', '1'), false);
});
