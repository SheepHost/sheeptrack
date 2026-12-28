import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start, type Harness } from './harness.js';

// A site that loads the script tag from the instance imports replay.js, consent.js and fingerprint.js
// with dynamic import(), which the browser fetches in CORS mode: without Access-Control-Allow-Origin
// the chunks are blocked and replays are never recorded.
const sdk = mkdtempSync(join(tmpdir(), 'st-sdk-'));
for (const f of ['sheeptrack.js', 'replay.js', 'consent.js', 'fingerprint.js', 'hints.js']) writeFileSync(join(sdk, f), `/* ${f} */`);
mkdirSync(join(sdk, 'esm'));
writeFileSync(join(sdk, 'esm', 'index.js'), '/* esm */');
process.env.SDK_DIR = sdk;

let h: Harness;
before(async () => { h = await start(); });
after(async () => { await h.close(); rmSync(sdk, { recursive: true, force: true }); });

const site = { origin: 'https://www.customer.example' };

test('SDK files answer CORS for any site, without credentials', async () => {
  for (const f of ['sheeptrack.js', 'replay.js', 'consent.js', 'fingerprint.js', 'hints.js']) {
    const res = await fetch(`${h.base}/sdk/${f}`, { headers: site });
    assert.equal(res.status, 200, f);
    assert.equal(res.headers.get('access-control-allow-origin'), '*', f);
    assert.equal(res.headers.get('access-control-allow-credentials'), null, f);
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin', f);
    assert.match(res.headers.get('content-type') ?? '', /javascript/, f);
    assert.equal(await res.text(), `/* ${f} */`, f);
  }
  // Without an Origin header (classic <script> tag), the header is there too: caches keep one copy for everybody.
  const plain = await fetch(`${h.base}/sdk/replay.js`);
  assert.equal(plain.headers.get('access-control-allow-origin'), '*');
  assert.doesNotMatch(plain.headers.get('vary') ?? '', /origin/i);
});

test('revalidation, HEAD and sub-folders keep the header', async () => {
  const first = await fetch(`${h.base}/sdk/replay.js`, { headers: site });
  const etag = first.headers.get('etag');
  assert.ok(etag);
  // After max-age the browser revalidates: a 304 without the header would make the cached copy unusable.
  // fetch() adds `cache-control: no-cache` to conditional requests unless one is set, and the server then skips the 304.
  const again = await fetch(`${h.base}/sdk/replay.js`, { headers: { ...site, 'if-none-match': etag, 'cache-control': 'max-age=0' } });
  assert.equal(again.status, 304);
  assert.equal(again.headers.get('access-control-allow-origin'), '*');
  const head = await fetch(`${h.base}/sdk/replay.js`, { method: 'HEAD', headers: site });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('access-control-allow-origin'), '*');
  const nested = await fetch(`${h.base}/sdk/esm/index.js`, { headers: site });
  assert.equal(nested.status, 200);
  assert.equal(nested.headers.get('access-control-allow-origin'), '*');
  assert.equal(nested.headers.get('cross-origin-resource-policy'), 'cross-origin');
});

test('a missing SDK file is a readable 404 for the site too', async () => {
  const res = await fetch(`${h.base}/sdk/nope.js`, { headers: site });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const folder = await fetch(`${h.base}/sdk`, { headers: site });
  assert.equal(folder.headers.get('access-control-allow-origin'), '*');
});

test('other routes get no CORS header', async () => {
  for (const path of ['/api/v1/auth/me', '/api/v1/nope', '/sdkx/replay.js', '/healthz', '/player/index.html']) {
    const res = await fetch(h.base + path, { headers: site });
    assert.equal(res.headers.get('access-control-allow-origin'), null, path);
    assert.equal(res.headers.get('cross-origin-resource-policy'), null, path);
  }
});
