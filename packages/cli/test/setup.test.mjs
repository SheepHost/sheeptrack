import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, main } from '../bin/sheeptrack.mjs';
import { addAfterImports, addEnv, addToHead, apply, checkTarget, detectFramework, detectPackageManager, plan, setup, unifiedDiff } from '../bin/setup.mjs';

const KEY = 'pk_test_123', HOST = 'https://st.example.com';
const T = { key: KEY, host: HOST };

/** A project folder from { path: content }. */
async function project(files) {
  const d = await mkdtemp(join(tmpdir(), 'st-setup-'));
  for (const [p, c] of Object.entries(files)) {
    await mkdir(dirname(join(d, p)), { recursive: true });
    await writeFile(join(d, p), typeof c === 'string' ? c : JSON.stringify(c));
  }
  return d;
}
const pkg = (deps, extra = {}) => ({ name: 'app', dependencies: deps, ...extra });
const tree = async (d, rel = '') => (await readdir(join(d, rel), { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [join(rel, e.name)]));

const FIXTURES = {
  angular: { 'package.json': pkg({ '@angular/core': '^21.0.0' }), 'pnpm-lock.yaml': '', 'src/main.ts': "import { bootstrapApplication } from '@angular/platform-browser';\nimport { App } from './app/app';\n\nbootstrapApplication(App).catch(console.error);\n" },
  next: { 'package.json': pkg({ next: '16.0.0', react: '19.0.0' }), 'package-lock.json': '{}', 'app/layout.tsx': "import type { Metadata } from 'next';\n\nexport default function Root({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang=\"en\">\n      <body className=\"x\">{children}</body>\n    </html>\n  );\n}\n", '.env.example': 'FOO=1' },
  nextPages: { 'package.json': pkg({ next: '16.0.0' }), 'pages/_app.js': "import '../styles.css';\n\nexport default function App({ Component, pageProps }) {\n  return <Component {...pageProps} />;\n}\n" },
  astro: { 'package.json': pkg({ astro: '5.0.0' }), 'src/layouts/Layout.astro': '---\n---\n<html>\n  <head>\n    <title>x</title>\n  </head>\n  <body><slot /></body>\n</html>\n' },
  vite: { 'package.json': pkg({ react: '19', vite: '7' }), 'yarn.lock': '', 'src/main.tsx': "import { StrictMode } from 'react';\nimport {\n  createRoot,\n} from 'react-dom/client';\nimport './index.css';\n\ncreateRoot(document.getElementById('root')!).render(<StrictMode />);\n" },
  html: { 'index.html': '<!doctype html>\n<html>\n<head>\n  <title>x</title>\n</head>\n<body></body>\n</html>\n' },
};

test('detects the framework from the dependencies', () => {
  assert.equal(detectFramework({ dependencies: { next: '1', react: '1', vite: '1' } }), 'next');
  assert.equal(detectFramework({ devDependencies: { '@angular/core': '1' } }), 'angular');
  assert.equal(detectFramework({ dependencies: { astro: '1', vite: '1' } }), 'astro');
  assert.equal(detectFramework({ dependencies: { react: '1', vite: '1' } }), 'vite');
  assert.equal(detectFramework({ dependencies: { nuxt: '1', vite: '1' } }), 'nuxt');
  assert.equal(detectFramework({ dependencies: { react: '1' } }), null);
  assert.equal(detectFramework({ dependencies: { constructor: '1' } }), null, 'inherited keys are not dependencies');
  assert.equal(detectFramework(null), null);
  assert.equal(detectFramework({}), null);
});

test('detects the package manager: packageManager field, then lockfile, else npm', () => {
  assert.equal(detectPackageManager(new Set(['yarn.lock']), { packageManager: 'pnpm@10.0.0' }), 'pnpm');
  assert.equal(detectPackageManager(new Set(['yarn.lock']), {}), 'yarn');
  assert.equal(detectPackageManager(new Set(['bun.lockb']), null), 'bun');
  assert.equal(detectPackageManager(new Set(), null), 'npm');
});

test('plans each fixture project with a diff, and the install command', async () => {
  const cases = { angular: ['pnpm add', ['src/main.ts']], next: ['npm install', ['app/layout.tsx', 'app/sheeptrack.tsx', '.env.local', '.env.example']], nextPages: ['npm install', ['pages/_app.js', '.env.local']], vite: ['yarn add', ['src/main.tsx', '.env.local']], astro: [null, ['src/layouts/Layout.astro']], html: [null, ['index.html']] };
  for (const [name, [cmd, files]] of Object.entries(cases)) {
    const d = await project(FIXTURES[name]);
    const p = await plan(d, T);
    assert.equal(p.status, 'ready', name);
    assert.deepEqual(p.changes.map((c) => c.file).sort(), [...files].sort(), name);
    assert.equal(p.install?.slice(0, 2).join(' ') ?? null, cmd, name);
    for (const c of p.changes) assert.match(c.diff, /^--- /, name);
    assert.ok(p.changes.every((c) => !c.after.includes('sk_')));
  }
});

test('angular: import and init go after the last import, public key as a literal', async () => {
  const p = await plan(await project(FIXTURES.angular), T);
  assert.equal(p.changes[0].after, "import { bootstrapApplication } from '@angular/platform-browser';\nimport { App } from './app/app';\nimport { init } from '@sheeptrack/web';\n\ninit(\"pk_test_123\", { host: \"https://st.example.com\" });\n\nbootstrapApplication(App).catch(console.error);\n");
});

test('vite: a multi-line import is not cut in two, and env goes to .env.local only', async () => {
  const p = await plan(await project(FIXTURES.vite), T);
  const main = p.changes.find((c) => c.file === 'src/main.tsx').after;
  assert.match(main, /from 'react-dom\/client';\nimport '.\/index.css';\nimport \{ init \} from '@sheeptrack\/web';\n\ninit\(import\.meta\.env\.VITE_SHEEPTRACK_KEY/);
  const env = p.changes.find((c) => c.file === '.env.local');
  assert.equal(env.action, 'create');
  assert.equal(env.after, 'VITE_SHEEPTRACK_KEY=pk_test_123\nVITE_SHEEPTRACK_HOST=https://st.example.com\n');
});

test('next app router: client component, layout patched inside <body>, env example gets empty names', async () => {
  const p = await plan(await project(FIXTURES.next), T);
  const layout = p.changes.find((c) => c.file === 'app/layout.tsx').after;
  assert.match(layout, /<body className="x">\n {8}<SheepTrack \/>\{children\}<\/body>/);
  assert.match(layout, /import \{ SheepTrack \} from '.\/sheeptrack';/);
  assert.match(p.changes.find((c) => c.file === 'app/sheeptrack.tsx').after, /^'use client';/);
  assert.equal(p.changes.find((c) => c.file === '.env.example').after, 'FOO=1\nNEXT_PUBLIC_SHEEPTRACK_KEY=\nNEXT_PUBLIC_SHEEPTRACK_HOST=\n');
});

test('astro and html: a script tag before </head>, with the right attributes', async () => {
  const a = (await plan(await project(FIXTURES.astro), T)).changes[0].after;
  assert.match(a, /^ {4}<script is:inline src="https:\/\/st\.example\.com\/sdk\/sheeptrack\.js" data-key="pk_test_123" data-host="https:\/\/st\.example\.com" defer><\/script>\n {2}<\/head>/m);
  const h = (await plan(await project(FIXTURES.html), T)).changes[0].after;
  assert.match(h, /\n {2}<script src="https:\/\/st\.example\.com\/sdk\/sheeptrack\.js" data-key="pk_test_123"[^>]*><\/script>\n<\/head>/);
});

test('html fallback: any project with an index.html and no known framework (CRA style)', async () => {
  const p = await plan(await project({ 'package.json': pkg({ react: '18', 'react-scripts': '5' }), 'public/index.html': FIXTURES.html['index.html'] }), T);
  assert.equal(p.framework, 'html');
  assert.equal(p.changes[0].file, 'public/index.html');
});

test('already configured: nothing planned, nothing to do', async () => {
  for (const [name, edit] of [['angular', "import { init } from '@sheeptrack/web';\n"], ['vite', "import { init } from '@sheeptrack/web';\n"], ['html', '<script data-key="pk_a" src="x/sheeptrack.js"></script>\n'], ['astro', '<head><script src="x/sdk/sheeptrack.js"></script></head>']]) {
    const files = { ...FIXTURES[name] };
    const k = Object.keys(files).find((f) => /main\.|index\.html|Layout/.test(f));
    files[k] = edit + (name === 'astro' ? '' : files[k]);
    const p = await plan(await project(files), T);
    assert.equal(p.status, 'already_configured', name);
    assert.equal(p.changes.length, 0, name);
  }
  const next = await plan(await project({ ...FIXTURES.next, 'app/layout.tsx': "import { SheepTrack } from './sheeptrack';\n<body></body>" }), T);
  assert.equal(next.status, 'already_configured');
});

test('no install when the dependency is there or with --no-install', async () => {
  const d = await project({ ...FIXTURES.angular, 'package.json': pkg({ '@angular/core': '1', '@sheeptrack/web': '^0.8.0' }) });
  assert.equal((await plan(d, T)).install, null);
  assert.equal((await plan(await project(FIXTURES.angular), { ...T, install: false })).install, null);
});

test('unsupported cases report a reason instead of changing anything', async () => {
  const nuxt = await plan(await project({ 'package.json': pkg({ nuxt: '4' }) }), T);
  assert.equal(nuxt.status, 'unsupported');
  assert.match(nuxt.notes[0], /Nuxt/);
  const none = await plan(await project({ 'package.json': pkg({ lodash: '1' }) }), T);
  assert.equal(none.status, 'unsupported');
  assert.equal(none.framework, null);
  const empty = await plan(await project({}), T);
  assert.equal(empty.status, 'unsupported');
  const noMain = await plan(await project({ 'package.json': pkg({ vite: '1' }) }), T);
  assert.equal(noMain.status, 'unsupported');
  assert.match(noMain.notes[0], /src\/main/);
  const noHead = await plan(await project({ 'index.html': '<p>fragment</p>' }), T);
  assert.equal(noHead.status, 'unsupported');
  await assert.rejects(plan(await project({ 'package.json': '{oops' }), T), /not valid JSON/);
  await assert.rejects(plan(await project(FIXTURES.html), { ...T, framework: 'nope' }), /Unknown framework/);
});

test('--framework overrides the detection', async () => {
  const p = await plan(await project({ ...FIXTURES.html, 'package.json': pkg({ next: '1' }) }), { ...T, framework: 'html' });
  assert.equal(p.framework, 'html');
});

test('CRLF files keep their line ending', async () => {
  const crlf = FIXTURES.angular['src/main.ts'].replace(/\n/g, '\r\n');
  const p = await plan(await project({ ...FIXTURES.angular, 'src/main.ts': crlf }), T);
  assert.ok(!/(^|[^\r])\n/.test(p.changes[0].after), 'no bare LF');
  assert.match(p.changes[0].after, /from '@sheeptrack\/web';\r\n\r\ninit\(/);
  const h = addToHead('<html>\r\n<head>\r\n</head>\r\n</html>\r\n', '<script></script>');
  assert.equal(h, '<html>\r\n<head>\r\n  <script></script>\r\n</head>\r\n</html>\r\n');
});

test('addAfterImports: no import, import-only file, side-effect import, no trailing newline', () => {
  assert.equal(addAfterImports('run();\n', 'import { a } from "x";', 'a();'), 'import { a } from "x";\n\na();\n\nrun();\n');
  assert.equal(addAfterImports("import './a.css'", 'import { a } from "x";', ''), "import './a.css'\nimport { a } from \"x\";");
  assert.equal(addAfterImports("import a from 'a';\nrun();", 'import { b } from "b";', ''), "import a from 'a';\nimport { b } from \"b\";\nrun();");
  assert.equal(addAfterImports('', 'import { a } from "x";', ''), 'import { a } from "x";\n\n');
});

test('addToHead: indentation, tag in the middle of a line, uppercase, none', () => {
  assert.equal(addToHead('<head>\n    </head>', 'X'), '<head>\n      X\n    </head>');
  assert.equal(addToHead('<head><title>t</title></head>', 'X'), '<head><title>t</title>X</head>');
  assert.equal(addToHead('<HEAD>\n</HEAD>', 'X'), '<HEAD>\n  X\n</HEAD>');
  assert.equal(addToHead('<body></body>', 'X'), null);
});

test('addEnv never changes a defined variable, handles no trailing newline and an empty file', () => {
  assert.equal(addEnv('A=1', { A: '2', B: '3' }), 'A=1\nB=3\n');
  assert.equal(addEnv('A=1\n', { A: '2' }), 'A=1\n');
  assert.equal(addEnv('', { A: '2' }), 'A=2\n');
  assert.equal(addEnv('# A=1\nexport B=2\n', { A: 'x', B: 'y' }), '# A=1\nexport B=2\nA=x\n', 'a commented name is not defined');
  assert.equal(addEnv('A=1\r\n', { B: '2' }), 'A=1\r\nB=2\r\n');
  assert.equal(addEnv('AB=1\n', { A: '2' }), 'AB=1\nA=2\n', 'a longer name is another variable');
});

test('unifiedDiff: create, edit with context, identical, big input', () => {
  assert.equal(unifiedDiff('a.txt', '', 'x\ny\n'), '--- /dev/null\n+++ b/a.txt\n+x\n+y');
  assert.equal(unifiedDiff('a.txt', '1\n2\n3\n4\n5\n6\n7\n8\n', '1\n2\n3\n4\nX\n6\n7\n8\n'), '--- a/a.txt\n+++ b/a.txt\n...\n 3\n 4\n-5\n+X\n 6\n 7\n...');
  assert.equal(unifiedDiff('a', 'x\n', 'x\n'), '--- a/a\n+++ b/a\n...');
  const big = Array.from({ length: 3000 }, (_, i) => 'l' + i).join('\n'), big2 = Array.from({ length: 3000 }, (_, i) => 'm' + i).join('\n');
  assert.match(unifiedDiff('b', big, big2), /^--- a\/b\n\+\+\+ b\/b\n-l0\n/, 'a huge replacement does not hang');
});

test('key and host checks', () => {
  assert.throws(() => checkTarget({ key: 'sk_live_x', host: HOST }, {}), /private key/);
  assert.throws(() => checkTarget({ key: 'pk_a"b', host: HOST }, {}), /public key/);
  assert.throws(() => checkTarget({ key: 'pk_' + 'a'.repeat(97), host: HOST }, {}), /public key/);
  assert.equal(checkTarget({ key: 'pk_' + 'a'.repeat(96), host: HOST }, {}).key.length, 99);
  assert.throws(() => checkTarget({ key: KEY, host: 'http://st.example.com' }, {}), /https/);
  assert.throws(() => checkTarget({ key: KEY, host: 'ftp://x' }, {}), /https/);
  assert.throws(() => checkTarget({ key: KEY, host: 'nope' }, {}), /not a valid URL/);
  assert.throws(() => checkTarget({ key: KEY, host: 'https://u:p@st.example.com' }, {}), /credentials/);
  assert.throws(() => checkTarget({ key: KEY, host: 'https://st.example.com/app' }, {}), /address only/);
  assert.equal(checkTarget({ key: KEY, host: 'http://localhost:3000' }, {}).host, 'http://localhost:3000');
  assert.equal(checkTarget({ key: KEY, host: HOST + '/' }, {}).host, HOST);
  assert.throws(() => checkTarget({}, {}), /Missing/);
  assert.deepEqual(checkTarget({}, { dryRun: true }), { key: 'pk_xxx', host: 'https://your-sheeptrack-host', placeholders: true });
});

/** setup() with captured output. */
async function run(dir, flags, { ask, exec = () => ({ status: 0 }), env = {} } = {}) {
  const out = [], err = [];
  const { opts } = parseArgs(['--dir', dir, ...flags]);
  const code = await setup(opts, env, { out: (s) => out.push(s), err: (s) => err.push(s), ask: ask ?? null, exec });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('--dry-run writes nothing, even with --yes, and works without a key (placeholders)', async () => {
  const d = await project(FIXTURES.angular);
  const before = await readFile(join(d, 'src/main.ts'), 'utf8');
  const r = await run(d, ['--dry-run', '--yes']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Dry run/);
  assert.match(r.out, /pk_xxx/);
  assert.equal(await readFile(join(d, 'src/main.ts'), 'utf8'), before);
});

test('without --yes and without a terminal nothing is written: exit 3', async () => {
  const d = await project(FIXTURES.html);
  const before = await readFile(join(d, 'index.html'), 'utf8');
  const r = await run(d, ['--key', KEY, '--host', HOST]);
  assert.equal(r.code, 3);
  assert.match(r.err, /--yes/);
  assert.equal(await readFile(join(d, 'index.html'), 'utf8'), before);
});

test('a terminal answer decides: no keeps the files, yes applies', async () => {
  const d = await project(FIXTURES.html);
  assert.equal((await run(d, ['--key', KEY, '--host', HOST], { ask: async () => false })).code, 3);
  assert.doesNotMatch(await readFile(join(d, 'index.html'), 'utf8'), /sheeptrack/);
  assert.equal((await run(d, ['--key', KEY, '--host', HOST], { ask: async () => true })).code, 0);
  assert.match(await readFile(join(d, 'index.html'), 'utf8'), /data-key="pk_test_123"/);
});

test('--yes applies, runs the install command first, and a second run changes nothing', async () => {
  const d = await project(FIXTURES.vite);
  const calls = [];
  const r = await run(d, ['--key', KEY, '--host', HOST, '--yes'], { exec: (c, a, _cwd) => { calls.push([c, ...a]); return { status: 0 }; } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(calls, [['yarn', 'add', '@sheeptrack/web']]);
  assert.match(await readFile(join(d, 'src/main.tsx'), 'utf8'), /@sheeptrack\/web/);
  assert.match(await readFile(join(d, '.env.local'), 'utf8'), /VITE_SHEEPTRACK_KEY=pk_test_123/);
  const again = await run(d, ['--key', KEY, '--host', HOST, '--yes'], { exec: () => assert.fail('no install the second time') });
  assert.equal(again.code, 0);
  assert.match(again.out, /already set up/);
});

test('an existing .env.local keeps its variables', async () => {
  const d = await project({ ...FIXTURES.vite, '.env.local': 'VITE_SHEEPTRACK_KEY=pk_mine\nOTHER=1' });
  assert.equal((await run(d, ['--key', KEY, '--host', HOST, '--yes', '--no-install'])).code, 0);
  assert.equal(await readFile(join(d, '.env.local'), 'utf8'), 'VITE_SHEEPTRACK_KEY=pk_mine\nOTHER=1\nVITE_SHEEPTRACK_HOST=https://st.example.com\n');
});

test('a failed install writes no file', async () => {
  const d = await project(FIXTURES.angular);
  const before = await readFile(join(d, 'src/main.ts'), 'utf8');
  const r = await run(d, ['--key', KEY, '--host', HOST, '--yes'], { exec: () => ({ status: 1 }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /pnpm add @sheeptrack\/web" failed/);
  assert.equal(await readFile(join(d, 'src/main.ts'), 'utf8'), before);
});

test('a file edited after the plan is not overwritten', async () => {
  const d = await project(FIXTURES.html);
  const p = await plan(d, T);
  await writeFile(join(d, 'index.html'), '<head></head><!-- edited -->');
  await assert.rejects(apply(d, p), /changed since the plan/);
  assert.equal(await readFile(join(d, 'index.html'), 'utf8'), '<head></head><!-- edited -->');
  const created = await plan(await project(FIXTURES.next), T);
  const d2 = await project(FIXTURES.next);
  await writeFile(join(d2, 'app/sheeptrack.tsx'), 'mine');
  await assert.rejects(apply(d2, created), /changed since the plan/, 'a file to create that now exists');
});

test('a write failure puts the files already written back', async () => {
  const d = await project(FIXTURES.next);
  const p = await plan(d, T);
  const layout = await readFile(join(d, 'app/layout.tsx'), 'utf8');
  // .env.example becomes a folder after the plan: writing it fails after the layout and the component were written.
  p.changes.find((c) => c.file === '.env.example').file = 'app';
  p.changes.find((c) => c.file === 'app').before = null;
  await assert.rejects(apply(d, p, { exec: () => ({ status: 0 }) }), /put back/);
  assert.equal(await readFile(join(d, 'app/layout.tsx'), 'utf8'), layout);
  assert.deepEqual((await tree(d, 'app')).sort(), ['app/layout.tsx']);
});

test('refuses a change outside the project', async () => {
  const d = await project(FIXTURES.html);
  await assert.rejects(apply(d, { changes: [{ file: '../evil.txt', before: null, after: 'x' }], install: null }), /outside the project/);
});

test('--json: one JSON object on stdout, nothing else, also for errors', async () => {
  const d = await project(FIXTURES.html);
  const ok = await run(d, ['--json', '--dry-run', '--key', KEY, '--host', HOST]);
  const o = JSON.parse(ok.out);
  assert.equal(o.framework, 'html');
  assert.equal(o.applied, false);
  assert.equal(o.changes[0].file, 'index.html');
  assert.match(o.changes[0].diff, /^\+/m);
  const needs = JSON.parse((await run(d, ['--json', '--key', KEY, '--host', HOST])).out);
  assert.deepEqual([needs.ok, needs.needsConfirmation, needs.applied], [false, true, false]);
  const applied = JSON.parse((await run(d, ['--json', '--yes', '--key', KEY, '--host', HOST])).out);
  assert.deepEqual([applied.ok, applied.applied, applied.written], [true, true, ['index.html']]);
  const bad = await run(d, ['--json', '--key', 'sk_x', '--host', HOST]);
  assert.equal(bad.code, 2);
  assert.match(JSON.parse(bad.out).error, /private key/);
  assert.equal(bad.err, '');
});

test('--json with a real install: what the package manager prints goes to stderr, stdout stays one JSON object', { skip: process.platform === 'win32' }, async () => {
  const d = await project(FIXTURES.next), tools = await project({ npm: '#!/bin/sh\necho "added 1 package"\n' });
  await chmod(join(tools, 'npm'), 0o755);
  const bin = fileURLToPath(new URL('../bin/sheeptrack.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [bin, 'setup', '--dir', d, '--key', KEY, '--host', HOST, '--json', '--yes'], { encoding: 'utf8', input: '', env: { ...process.env, PATH: tools + ':' + process.env.PATH } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).applied, true);
  assert.match(r.stderr, /added 1 package/);
});

test('Vite and Next say that the variables must exist where the site is built; the others have none', async () => {
  for (const [name, v] of [['vite', 'VITE_SHEEPTRACK_KEY'], ['next', 'NEXT_PUBLIC_SHEEPTRACK_KEY'], ['nextPages', 'NEXT_PUBLIC_SHEEPTRACK_KEY']]) assert.match((await plan(await project(FIXTURES[name]), T)).notes.join(), new RegExp('Set ' + v + ' and .*CI'), name);
  for (const name of ['angular', 'astro', 'html']) assert.doesNotMatch((await plan(await project(FIXTURES[name]), T)).notes.join(), /CI/, name);
});

test('key and host can come from the environment', async () => {
  const d = await project(FIXTURES.html);
  const r = await run(d, ['--yes'], { env: { SHEEPTRACK_KEY: KEY, SHEEPTRACK_HOST: HOST } });
  assert.equal(r.code, 0, r.err);
  assert.match(await readFile(join(d, 'index.html'), 'utf8'), /data-host="https:\/\/st\.example\.com"/);
});

test('missing key on a real run is a usage error, nothing written', async () => {
  const d = await project(FIXTURES.html);
  const r = await run(d, ['--yes']);
  assert.equal(r.code, 2);
  assert.match(r.err, /Missing --key/);
});

test('unsupported project: exit 1 with the reason', async () => {
  const r = await run(await project({}), ['--key', KEY, '--host', HOST, '--yes']);
  assert.equal(r.code, 1);
  assert.match(r.out, /not detected/);
});

test('the command line: help, flags without a value, extra argument', async () => {
  const bin = fileURLToPath(new URL('../bin/sheeptrack.mjs', import.meta.url));
  const run2 = (...a) => spawnSync(process.execPath, [bin, ...a], { encoding: 'utf8', input: '' });
  assert.match(run2('setup', '--help').stdout, /sheeptrack setup/);
  assert.equal(run2('setup', 'extra').status, 2);
  assert.equal(run2('setup', '--json=1').status, 2);
  const d = await project(FIXTURES.html);
  const r = run2('setup', '--dir', d, '--key', KEY, '--host', HOST, '--json'); // no terminal, no --yes
  assert.equal(r.status, 3);
  assert.equal(JSON.parse(r.stdout).needsConfirmation, true);
  assert.equal(parseArgs(['setup', '--dry-run', '--dir', 'x']).opts['dry-run'], true);
  assert.equal(parseArgs(['setup', '--dry-run', 'y']).positional[1], 'y', 'a flag does not swallow the next word');
});

test('the existing sourcemaps command still refuses an unknown command', async () => {
  assert.equal(await main(['oops']), 2);
});
