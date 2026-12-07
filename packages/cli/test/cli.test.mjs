import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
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

test('collect follows symbolic links only inside --dir; broken links and loops are skipped', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-')), outside = await mkdtemp(join(tmpdir(), 'st-cli-out-'));
  await mkdir(join(d, 'assets'));
  await mkdir(join(d, 'lib2'));
  await writeFile(join(outside, 'real.js.map'), '{}');
  await writeFile(join(outside, 'other.js.map'), '{}');
  await writeFile(join(d, 'assets', 'app.js.map'), '{}');
  await writeFile(join(d, 'lib2', 'b.js.map'), '{}');
  await symlink(join(d, 'assets', 'app.js.map'), join(d, 'linked.js.map')); // file link inside: followed
  await symlink(join(d, 'nowhere.js.map'), join(d, 'broken.js.map')); // broken link
  await symlink(d, join(d, 'assets', 'loop')); // back to the root: would never end
  await symlink(join(d, 'assets'), join(d, 'assets', 'self')); // link to its own folder
  await symlink(outside, join(d, 'linkdir')); // outside --dir: not followed
  await symlink(join(outside, 'real.js.map'), join(d, 'linked-out.js.map')); // file outside --dir: not followed either
  const names = (await collect({ dir: d })).map((f) => f.name).sort();
  assert.deepEqual(names, ['assets/app.js.map', 'lib2/b.js.map', 'linked.js.map']);
});

test('collect: a link into node_modules or .git is not followed (the name of the entry is not what is checked), whatever the link is called', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'node_modules', 'dep'), { recursive: true });
  await mkdir(join(d, '.git'));
  await writeFile(join(d, 'node_modules', 'dep', 'x.js.map'), '{}');
  await writeFile(join(d, '.git', 'y.js.map'), '{}');
  await writeFile(join(d, 'app.js.map'), '{}');
  await symlink(join(d, 'node_modules', 'dep'), join(d, 'deps')); // link to a folder under node_modules
  await symlink(join(d, 'node_modules', 'dep', 'x.js.map'), join(d, 'x-link.js.map')); // link to a file under node_modules
  await symlink(join(d, '.git'), join(d, 'history'));
  assert.deepEqual((await collect({ dir: d })).map((f) => f.name), ['app.js.map']);
});

test('collect: two links to one folder do not upload it twice (a real folder is entered once)', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'lib2'));
  await writeFile(join(d, 'lib2', 'b.js.map'), '{}');
  await symlink(join(d, 'lib2'), join(d, 'a-link'));
  await symlink(join(d, 'lib2'), join(d, 'z-link'));
  assert.deepEqual((await collect({ dir: d })).map((f) => f.name), ['lib2/b.js.map']); // by its real route, whatever the order of the names
});

test('collect: --dir pointing into a folder that is itself under node_modules still works (only what is below --dir counts)', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  const dist = join(d, 'node_modules', 'pkg', 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(join(dist, 'a.js.map'), '{}');
  await writeFile(join(dist, 'b.js.map'), '{}');
  await symlink(join(dist, 'b.js.map'), join(dist, 'c.js.map'));
  assert.deepEqual((await collect({ dir: dist })).map((f) => f.name), ['a.js.map', 'b.js.map', 'c.js.map']);
});

test('--file: more than one R8 file, or two --file .map with one name, is refused with exit code 2 (they would overwrite each other)', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'a')); await mkdir(join(d, 'b'));
  for (const f of ['mapping.txt', 'mapping-old.txt', 'a/app.js.map', 'b/app.js.map']) await writeFile(join(d, f), '{}');
  const base = ['sourcemaps', 'upload', '--release', '1', '--url', 'http://127.0.0.1:1', '--key', 'sk_x'];
  let r = await runMain([...base, '--file', join(d, 'mapping.txt'), '--file', join(d, 'mapping-old.txt')]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Only one R8 mapping file/);
  r = await runMain([...base, '--file', join(d, 'a/app.js.map'), '--file', join(d, 'b/app.js.map')]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Two different --file entries would be uploaded as "app\.js\.map"/);
  // two --dir folders with the same relative name: not refused (unchanged behaviour)
  assert.equal((await collect({ dir: [join(d, 'a'), join(d, 'b')] })).length, 2);
  // the same file twice, or once by --dir and once by --file, is one upload; one R8 file with maps is fine
  assert.deepEqual((await collect({ file: [join(d, 'a/app.js.map'), join(d, 'a/app.js.map')] })).length, 1);
  assert.deepEqual((await collect({ dir: join(d, 'a'), file: join(d, 'a/app.js.map') })).length, 1);
  assert.deepEqual((await collect({ file: [join(d, 'mapping.txt'), join(d, 'b/app.js.map')] })).map((f) => f.name).sort(), ['app.js.map', 'mapping.txt']);
  assert.equal((await collect({ file: [join(d, 'mapping.txt'), join(d, 'mapping.txt')] })).length, 1);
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

/** Delays requested from setTimeout (shortened to 0) during one failing then succeeding upload. */
async function delaysFor(header, env) {
  const delays = [];
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...a) => { delays.push(ms); return orig(fn, 0, ...a); };
  try {
    await withServer((n) => (n < 1 ? [503, header === undefined ? {} : { 'retry-after': header }] : [200]), async (url) => {
      const r = await uploadOne(url, env);
      assert.equal(r.code, 0, String(header));
    });
  } finally { globalThis.setTimeout = orig; }
  return delays;
}

test('Retry-After: an absurd value is capped at 10 s, a garbage one is ignored', async () => {
  for (const [header, expected] of [['3600', 10_000], ['not-a-date', 5], ['0', 0]]) {
    assert.ok((await delaysFor(header)).includes(expected), header);
  }
});

test('Retry-After: only whole seconds or an HTTP date count; "1.5", "1e3", "-1", ISO dates are ignored (they used to parse as a date in the past: no wait)', async () => {
  for (const header of ['1.5', '1e3', '-1', '+2', '0x10', '1 2', '2025-01-01T00:00:00Z', 'Wed, 99 Foo 2025 99:99:99 GMT', '  ']) {
    const d = await delaysFor(header);
    assert.ok(d.includes(5), `${JSON.stringify(header)} must fall back to the backoff (5 ms): ${JSON.stringify(d)}`);
    assert.ok(!d.includes(0), `${JSON.stringify(header)} must not mean "no wait": ${JSON.stringify(d)}`);
  }
  const inThree = new Date(Date.now() + 3000).toUTCString(); // valid HTTP date: waits until then (to the second)
  const d = await delaysFor(inThree);
  assert.ok(d.some((x) => x > 1500 && x <= 3000), `${inThree}: ${JSON.stringify(d)}`);
  assert.ok((await delaysFor(new Date(Date.now() - 60_000).toUTCString())).includes(0), 'a date in the past: retry at once');
  assert.ok((await delaysFor(new Date(Date.now() + 3_600_000).toUTCString())).includes(10_000), 'a date far ahead is capped');
});

test('SHEEPTRACK_RETRY_BASE_MS: a number is used; anything else (text, empty, negative, NaN) falls back to 500 instead of NaN', async () => {
  const first = async (v) => (await delaysFor(undefined, { SHEEPTRACK_RETRY_BASE_MS: v }));
  assert.ok((await first('40')).includes(40));
  assert.ok((await first('0')).includes(0));
  for (const bad of ['abc', '', '  ', '-5', 'NaN', 'Infinity', '12ms']) {
    const d = await first(bad);
    assert.ok(d.includes(500), `${JSON.stringify(bad)}: ${JSON.stringify(d)}`);
    assert.ok(!d.some((x) => Number.isNaN(x)), `${JSON.stringify(bad)} gave NaN`);
  }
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

test('parseArgs: an option that expects a value does not swallow the next flag (--key --release 1)', () => {
  assert.throws(() => parseArgs(['--key', '--release', '1']), /Missing value for --key/);
  assert.throws(() => parseArgs(['--release', '1', '--key']), /Missing value for --key/);
  assert.deepEqual(parseArgs(['--key=--odd', '--release', '1']).opts, { key: '--odd', release: '1' }, '--k=v still takes anything');
});

test('main: a missing option value is a usage error (exit 2), and the key is never taken from the next flag', async () => {
  const r = await runMain(['sourcemaps', 'upload', '--key', '--release', '1', '--dir', '.', '--url', 'https://x.test']);
  assert.equal(r.code, 2);
  assert.match(r.err, /Missing value for --key/);
});

test('main: anything but "sourcemaps upload" exits 2, no argument included; --help exits 0', async () => {
  for (const argv of [[], ['sourcemaps'], ['upload'], ['sourcemaps', 'download'], ['oops']]) {
    const r = await runMain(argv);
    assert.equal(r.code, 2, JSON.stringify(argv));
    assert.match(r.err, /Usage:/);
  }
  assert.equal((await runMain(['--help'])).code, 0);
  assert.equal(spawnSync(process.execPath, [fileURLToPath(new URL('../bin/sheeptrack.mjs', import.meta.url))], { encoding: 'utf8' }).status, 2);
});

test('collect: an unreadable sub-folder is skipped with a message, the rest is still found; an unreadable --dir is an error', { skip: process.getuid?.() === 0 && 'root ignores file modes' }, async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  await mkdir(join(d, 'a')); await mkdir(join(d, 'locked')); await mkdir(join(d, 'z'));
  await writeFile(join(d, 'a', 'a.js.map'), '{}');
  await writeFile(join(d, 'locked', 'x.js.map'), '{}');
  await writeFile(join(d, 'z', 'z.js.map'), '{}'); // sorted after the locked folder: it must still be reached
  await chmod(join(d, 'locked'), 0o000);
  const err = [], e = console.error;
  console.error = (m) => err.push(String(m));
  try {
    assert.deepEqual((await collect({ dir: d })).map((f) => f.name), ['a/a.js.map', 'z/z.js.map']);
    assert.match(err.join('\n'), /skipped .*locked: EACCES/);
    await assert.rejects(collect({ dir: join(d, 'locked') }), /EACCES/);
  } finally { console.error = e; await chmod(join(d, 'locked'), 0o755); }
});

test('--file: only a .map or an R8 mapping*.txt is accepted (exit 2), so a stray file is never uploaded as mapping.txt', async () => {
  const d = await mkdtemp(join(tmpdir(), 'st-cli-'));
  for (const f of ['.env', 'secret.pem', 'notes.txt', 'proguard.cfg', 'app.js']) await writeFile(join(d, f), 'x');
  const base = ['sourcemaps', 'upload', '--release', '1', '--url', 'http://127.0.0.1:1', '--key', 'sk_x'];
  for (const f of ['.env', 'secret.pem', 'notes.txt', 'proguard.cfg', 'app.js']) {
    const r = await runMain([...base, '--file', join(d, f)]);
    assert.equal(r.code, 2, f);
    assert.match(r.err, /expects a \.map file or an R8 mapping\*\.txt/);
  }
  for (const f of ['mapping.txt', 'mapping-1.4.2.txt', 'a.js.map']) assert.equal((await collect({ file: join(d, f) })).length, 1, f);
});

test('a redirect from the server is refused: the key is not sent anywhere else, and it is not retried', async () => {
  let targetHits = 0, firstHits = 0;
  const target = createServer((req, res) => { targetHits++; req.resume(); res.writeHead(200).end('{}'); });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const first = createServer((req, res) => { firstHits++; req.resume(); req.on('end', () => res.writeHead(307, { location: `http://127.0.0.1:${target.address().port}/api/v1/sourcemaps` }).end()); });
  await new Promise((r) => first.listen(0, '127.0.0.1', r));
  try {
    const r = await uploadOne(`http://127.0.0.1:${first.address().port}`);
    assert.equal(r.code, 1);
    assert.match(r.err, /redirect/i);
    assert.equal(targetHits, 0);
    assert.equal(firstHits, 1, 'refused at once, not retried');
  } finally { first.closeAllConnections(); target.closeAllConnections(); await Promise.all([new Promise((r) => first.close(r)), new Promise((r) => target.close(r))]); }
});

test('the version in package.json has its entry at the top of the CHANGELOG, and the CHANGELOG is published', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const log = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  assert.equal(/^## \[?(\d+\.\d+\.\d+)/m.exec(log)?.[1], pkg.version);
  assert.ok(pkg.files.includes('CHANGELOG.md'));
  assert.match(log, /exit(s)? with code 2/);
  assert.match(log, /redirect/);
});
