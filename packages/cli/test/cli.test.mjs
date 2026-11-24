import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, main, parseArgs } from '../bin/sheeptrack.mjs';

test('parseArgs handles "--k v" and "--k=v"', () => {
  assert.deepEqual(parseArgs(['sourcemaps', 'upload', '--release', '1.0', '--dir=dist']), { positional: ['sourcemaps', 'upload'], opts: { release: '1.0', dir: 'dist' } });
  assert.throws(() => parseArgs(['--release']), /Missing value/);
});

test('collect finds nested *.map with portable relative names', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'assets'));
  await writeFile(join(d, 'assets', 'app.js.map'), '{}');
  await writeFile(join(d, 'assets', 'app.js'), '');
  assert.deepEqual((await collect({ dir: d })).map((f) => f.name), ['assets/app.js.map']);
});

test('runs through a node_modules/.bin style symlink', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  const link = join(d, 'sheeptrack');
  await symlink(fileURLToPath(new URL('../bin/sheeptrack.mjs', import.meta.url)), link);
  const r = spawnSync(process.execPath, [link, 'oops'], { encoding: 'utf8' });
  assert.equal(r.status, 2); // main() ran, instead of a silent exit 0
  assert.match(r.stderr, /Usage:/);
});

test('--dir and --file are repeatable: one occurrence stays a string, several become a list', async () => {
  assert.deepEqual(parseArgs(['--file', 'a.map', '--file=b.map', '--file', 'c.map']).opts.file, ['a.map', 'b.map', 'c.map']);
  assert.equal(parseArgs(['--file', 'a.map']).opts.file, 'a.map');
  assert.equal(parseArgs(['--release', '1', '--release', '2']).opts.release, '2', 'other options: last one wins');
  const d1 = await mkdtemp(join(tmpdir(), 'st-cli-')), d2 = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await writeFile(join(d1, 'a.js.map'), '{}');
  await writeFile(join(d2, 'b.js.map'), '{}');
  assert.deepEqual((await collect({ dir: [d1, d2] })).map((f) => f.name).sort(), ['a.js.map', 'b.js.map']);
});

test('--file: any R8 file is uploaded as mapping.txt (the only name the server accepts), a .map keeps its name', async () => {
  const names = (file) => collect({ file }).then((r) => r.map((f) => f.name));
  assert.deepEqual(await names('build/outputs/mapping/release/mapping-1.4.2.txt'), ['mapping.txt']);
  assert.deepEqual(await names('mapping.txt'), ['mapping.txt']);
  assert.deepEqual(await names('dist/app.js.map'), ['app.js.map']);
});

async function runMain(argv, env = {}) {
  const err = [], out = [];
  const e = console.error, l = console.log;
  console.error = (m) => err.push(String(m)); console.log = (m) => out.push(String(m));
  try { return { code: await main(argv, env), err: err.join('\n'), out: out.join('\n') }; } finally { console.error = e; console.log = l; }
}

test('refuses to send the key over plain http, except to loopback', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await writeFile(join(d, 'a.js.map'), '{}');
  const base = ['sourcemaps', 'upload', '--release', '1', '--dir', d, '--key', 'sk_x'];
  for (const url of ['http://sheeptrack.internal', 'http://localhost.evil.test', 'ftp://x', 'http://127.0.0.1.evil.test']) {
    const r = await runMain([...base, '--url', url]);
    assert.equal(r.code, 2, url);
    assert.match(r.err, /Refusing/, url);
  }
  // loopback is allowed: it gets as far as the (refused) connection, and the error names the file
  const r = await runMain([...base, '--url', 'http://127.0.0.1:1']);
  assert.equal(r.code, 1);
  assert.match(r.err, /FAILED a\.js\.map: /);
});

test('collect follows symbolic links to .map files and folders, skips broken links, survives loops', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-')), outside = await mkdtemp(join(tmpdir(), 'st-cli-out-'));
  await mkdir(join(d, 'assets'));
  await writeFile(join(outside, 'real.js.map'), '{}');
  await writeFile(join(outside, 'other.js.map'), '{}');
  await symlink(join(outside, 'real.js.map'), join(d, 'linked.js.map')); // file link
  await symlink(outside, join(d, 'linkdir')); // folder link
  await symlink(join(d, 'nowhere.js.map'), join(d, 'broken.js.map')); // broken link
  await symlink(d, join(d, 'assets', 'loop')); // back to the root: would never end
  await symlink(join(d, 'assets'), join(d, 'assets', 'self')); // link to its own folder
  await writeFile(join(d, 'assets', 'app.js.map'), '{}');
  const names = (await collect({ dir: d })).map((f) => f.name).sort();
  assert.deepEqual(names, ['assets/app.js.map', 'linkdir/other.js.map', 'linkdir/real.js.map', 'linked.js.map']);
});

test('collect: --dir itself may be a symbolic link to a folder', async () => {
  const real = await mkdtemp(join(tmpdir(), 'st-cli-')), l = join(await mkdtemp(join(tmpdir(), 'st-cli-')), 'dist');
  await writeFile(join(real, 'a.js.map'), '{}');
  await symlink(real, l);
  assert.deepEqual((await collect({ dir: l })).map((f) => f.name), ['a.js.map']);
});

/** Throw-away HTTP server: `script` gives, per request number (0, 1, ...), a [status, headers] answer. */
async function withServer(script, fn) {
  const hits = [];
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits.push(Date.now());
      const [status, headers = {}] = script(hits.length - 1);
      res.writeHead(status, headers).end(status < 300 ? '{}' : `status ${status}`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, hits); } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
}
async function uploadOne(url, extraEnv = {}) {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await writeFile(join(d, 'a.js.map'), '{}');
  return runMain(['sourcemaps', 'upload', '--release', '1', '--dir', d, '--url', url, '--key', 'sk_x'], { SHEEPTRACK_RETRY_BASE_MS: '5', ...extraEnv });
}

test('retries 429 / 502 / 503 / 504 and succeeds as soon as the server recovers', async () => {
  for (const status of [429, 502, 503, 504]) {
    await withServer((n) => (n < 2 ? [status] : [200]), async (url, hits) => {
      const r = await uploadOne(url);
      assert.equal(r.code, 0, `${status}: ${r.err}`);
      assert.equal(hits.length, 3, String(status));
      assert.match(r.out, /1\/1 files uploaded/);
    });
  }
});

test('gives up after 3 attempts and reports the last status', async () => {
  await withServer(() => [503], async (url, hits) => {
    const r = await uploadOne(url);
    assert.equal(r.code, 1);
    assert.equal(hits.length, 3);
    assert.match(r.err, /FAILED a\.js\.map: HTTP 503/);
  });
});

test('other 4xx / 5xx are final: one attempt only', async () => {
  for (const status of [400, 401, 403, 404, 413, 422, 500, 501]) {
    await withServer(() => [status], async (url, hits) => {
      const r = await uploadOne(url);
      assert.equal(r.code, 1, String(status));
      assert.equal(hits.length, 1, `${status} must not be retried`);
      assert.match(r.err, new RegExp(`HTTP ${status}`));
    });
  }
});

test('the backoff doubles, and Retry-After wins (capped at 10 s)', async () => {
  await withServer((n) => (n < 2 ? [503] : [200]), async (url, hits) => {
    await uploadOne(url, { SHEEPTRACK_RETRY_BASE_MS: '80' });
    const [a, b, c] = hits;
    assert.ok(b - a >= 70 && c - b >= 150, `gaps ${b - a} / ${c - b}`);
  });
  await withServer((n) => (n < 1 ? [429, { 'retry-after': '1' }] : [200]), async (url, hits) => {
    const r = await uploadOne(url, { SHEEPTRACK_RETRY_BASE_MS: '5' });
    assert.equal(r.code, 0);
    assert.ok(hits[1] - hits[0] >= 950, `Retry-After: 1 must be waited, got ${hits[1] - hits[0]} ms`);
  });
});

test('Retry-After: an absurd value is capped at 10 s, a garbage one is ignored', async () => {
  // Checked on the unit level through the delay actually requested from setTimeout.
  const delays = [];
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => { delays.push(ms); return orig(fn, 0, ...a); };
  try {
    for (const [header, expected] of [['3600', 10_000], ['not-a-date', 5], ['0', 0]]) {
      delays.length = 0;
      await withServer((n) => (n < 1 ? [503, { 'retry-after': header }] : [200]), async (url) => {
        const r = await uploadOne(url);
        assert.equal(r.code, 0, header);
      });
      assert.ok(delays.includes(expected), `${header}: ${JSON.stringify(delays)}`);
    }
  } finally { globalThis.setTimeout = orig; }
});

test('a network error is retried too (the server comes up between attempts)', async () => {
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => res.writeHead(200).end('{}')); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r)); // nobody listens: connection refused
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await writeFile(join(d, 'a.js.map'), '{}');
  const argv = ['sourcemaps', 'upload', '--release', '1', '--dir', d, '--url', `http://127.0.0.1:${port}`, '--key', 'sk_x'];
  const pending = runMain(argv, { SHEEPTRACK_RETRY_BASE_MS: '150' });
  await new Promise((r) => setTimeout(r, 60)); // first attempt has failed, the retry is pending
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  try {
    const r = await pending;
    assert.equal(r.code, 0, r.err);
  } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
});
