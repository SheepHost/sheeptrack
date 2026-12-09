import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildFileArgs, globToRegExp, parsePaths, resolveRelease, run } from '../run.mjs';

const tmp = () => mkdtemp(join(tmpdir(), 'st-action-'));
const put = async (root, rel, text = '{}') => { await mkdir(join(root, rel, '..'), { recursive: true }); await writeFile(join(root, rel), text); };

test('release: input wins, then the tag name, then the commit SHA', () => {
  assert.equal(resolveRelease({ INPUT_RELEASE: ' 1.2.3 ', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v9', GITHUB_SHA: 'abc' }), '1.2.3');
  assert.equal(resolveRelease({ INPUT_RELEASE: '', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.4.2', GITHUB_SHA: 'abc' }), 'v1.4.2');
  assert.equal(resolveRelease({ GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main', GITHUB_SHA: 'a'.repeat(40) }), 'a'.repeat(40));
});

test('release: empty, too long and unsafe values are refused', () => {
  assert.throws(() => resolveRelease({}), /No release/);
  assert.throws(() => resolveRelease({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'release/1.0' }), /not accepted/);
  assert.throws(() => resolveRelease({ INPUT_RELEASE: 'a b' }), /not accepted/);
  assert.equal(resolveRelease({ INPUT_RELEASE: 'a'.repeat(100) }).length, 100);
  assert.throws(() => resolveRelease({ INPUT_RELEASE: 'a'.repeat(101) }), /not accepted/);
});

test('paths: one per line, blanks ignored, default dist', () => {
  assert.deepEqual(parsePaths(undefined), ['dist']);
  assert.deepEqual(parsePaths(' \n \r\n'), ['dist']);
  assert.deepEqual(parsePaths('dist\r\n\n  build/app.js.map  \n'), ['dist', 'build/app.js.map']);
});

test('glob: **, *, ?, braces and literal dots', () => {
  const m = (g, s) => globToRegExp(g).test(s);
  assert.ok(m('**/*.map', 'a.map') && m('**/*.map', 'x/y/a.map'));
  assert.ok(!m('*.map', 'x/a.map'));
  assert.ok(!m('**/*.map', 'a.mapx') && !m('*.map', 'a-map'));
  assert.ok(m('a?.map', 'ab.map') && !m('a?.map', 'a/.map'));
  assert.ok(m('{a,b}/*.map', 'b/x.map') && !m('{a,b}/*.map', 'c/x.map'));
  assert.ok(m('assets/**', 'assets/x/y.js.map'));
  assert.throws(() => globToRegExp('{a,b'), /Unbalanced/);
});

test('buildFileArgs: folder, file, pattern with kept relative names, nothing matching', async () => {
  const d = await tmp();
  await put(d, 'dist/assets/app-1.js.map');
  await put(d, 'dist/main.js.map');
  await put(d, 'dist/main.js', 'x');
  await put(d, 'dist/node_modules/x/y.js.map');
  await put(d, 'out/mapping-1.4.txt', 'a -> b:');
  const folder = await buildFileArgs(['dist'], d);
  assert.deepEqual(folder.args, ['--dir', join(d, 'dist')]);
  const file = await buildFileArgs(['dist/main.js.map'], d);
  assert.deepEqual(file.args, ['--file', join(d, 'dist/main.js.map')]);
  const g = await buildFileArgs(['dist/**/*.map', 'out/mapping*.txt'], d);
  try {
    assert.equal(g.args[0], '--dir');
    assert.equal(g.count, 3, 'two maps (node_modules skipped) and one mapping file');
    assert.deepEqual(g.args.slice(2), ['--file', join(d, 'out/mapping-1.4.txt')]);
    assert.ok((await readFile(join(g.args[1], 'assets/app-1.js.map'), 'utf8')) === '{}', 'relative path kept');
    await readFile(join(g.args[1], 'main.js.map'));
    await assert.rejects(readFile(join(g.args[1], 'node_modules/x/y.js.map')));
  } finally { await (await import('node:fs/promises')).rm(g.stage, { recursive: true, force: true }); }
  await assert.rejects(buildFileArgs(['dist/**/*.nope'], d), /No \*\.map/);
  await assert.rejects(buildFileArgs(['missing/**/*.map'], d), /Folder not found/);
  await assert.rejects(buildFileArgs(['missing'], d), /Path not found/);
});

/** A fake CLI that writes its arguments and the SHEEPTRACK_* variables to a JSON file, then exits with the given code. */
async function fakeCli(code = 0) {
  const d = await tmp();
  const script = join(d, 'cli.mjs');
  await writeFile(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(d, 'seen.json'))}, JSON.stringify({ argv: process.argv.slice(2), url: process.env.SHEEPTRACK_URL, key: process.env.SHEEPTRACK_API_KEY, leaked: Object.keys(process.env).filter((k) => k.startsWith('INPUT_')) })); process.exit(${code});`);
  return { cli: [process.execPath, script], seen: async () => JSON.parse(await readFile(join(d, 'seen.json'), 'utf8')), dir: d };
}
const quiet = async (fn) => { const log = console.log, err = console.error; console.log = () => {}; console.error = () => {}; try { return await fn(); } finally { console.log = log; console.error = err; } };

test('run: passes release, files, url and key (key by environment only) to the CLI, writes the output', async () => {
  const d = await tmp();
  await put(d, 'dist/a.js.map');
  const f = await fakeCli();
  const out = join(d, 'gh-output');
  const code = await quiet(() => run({ INPUT_HOST: 'https://st.example', INPUT_API_KEY: 'sk_secret', INPUT_PATH: 'dist', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v2.0.0', GITHUB_OUTPUT: out }, { cli: f.cli, cwd: d }));
  assert.equal(code, 0);
  const s = await f.seen();
  assert.deepEqual(s.argv, ['sourcemaps', 'upload', '--release', 'v2.0.0', '--dir', join(d, 'dist')]);
  assert.equal(s.url, 'https://st.example');
  assert.equal(s.key, 'sk_secret');
  assert.ok(!s.argv.includes('sk_secret'));
  assert.deepEqual(s.leaked, []);
  assert.equal(await readFile(out, 'utf8'), 'release=v2.0.0\n');
});

test('run: the CLI exit code is returned and no output is written on failure', async () => {
  const d = await tmp();
  await put(d, 'dist/a.js.map');
  const f = await fakeCli(1);
  const out = join(d, 'gh-output');
  const code = await quiet(() => run({ INPUT_HOST: 'https://st.example', INPUT_API_KEY: 'sk_x', INPUT_RELEASE: '1', GITHUB_OUTPUT: out }, { cli: f.cli, cwd: d }));
  assert.equal(code, 1);
  await assert.rejects(readFile(out));
});

test('run: bad input exits 2 without starting the CLI', async () => {
  const d = await tmp();
  await put(d, 'dist/a.js.map');
  const f = await fakeCli();
  const base = { INPUT_HOST: 'https://st.example', INPUT_API_KEY: 'sk_x', INPUT_RELEASE: '1' };
  for (const env of [{ ...base, INPUT_HOST: '' }, { ...base, INPUT_API_KEY: ' ' }, { ...base, INPUT_API_KEY: 'sk a' }, { ...base, INPUT_RELEASE: 'a/b' }, { ...base, INPUT_PATH: 'nope' }, { ...base, INPUT_PATH: 'dist/**/*.nope' }, { ...base, INPUT_CLI_VERSION: 'x; rm' }]) {
    assert.equal(await quiet(() => run(env, { cli: f.cli, cwd: d })), 2, JSON.stringify(env));
  }
  await assert.rejects(f.seen(), 'the CLI never ran');
});

test('run: a pattern upload stages the maps and removes the staging folder afterwards', async () => {
  const d = await tmp();
  await put(d, 'build/x/a.js.map');
  const f = await fakeCli();
  assert.equal(await quiet(() => run({ INPUT_HOST: 'http://localhost:3000', INPUT_API_KEY: 'sk_x', INPUT_RELEASE: '1', INPUT_PATH: 'build/**/*.map' }, { cli: f.cli, cwd: d })), 0);
  const stagedDir = (await f.seen()).argv.at(-1);
  await assert.rejects(readFile(join(stagedDir, 'x/a.js.map')), 'staging folder removed');
});
